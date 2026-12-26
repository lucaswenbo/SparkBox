import {planAlarm, activeAlarm} from "./reminders.js"
export const ALARM_LOG_KEY = "sb_v1_agenda_alarm_log"
const number = (x) => Number.isFinite(x) && x >= 0
export function validAlarmRecord(r) {
  if (!r || typeof r.id !== "string" || !r.id || typeof r.owner !== "string" || !r.owner || ["pending", "accepted", "rejected", "cleared"].indexOf(r.state) < 0) return false
  if (typeof r.title !== "string" || !r.title || typeof r.summary !== "string" || !r.summary || !number(r.submittedAt) || !number(r.at)) return false
  const p = r.payload
  if (!p || !Number.isInteger(p.hour) || p.hour < 0 || p.hour > 23 || !Number.isInteger(p.minute) || p.minute < 0 || p.minute > 59 || p.vibrate !== true || typeof p.message !== "string" || !p.message || Array.from(p.message).length > 10) return false
  if (p.days !== undefined && (!Array.isArray(p.days) || !p.days.length || p.days.length > 7 || p.days.some((d, i) => !Number.isInteger(d) || d < 0 || d > 6 || p.days.indexOf(d) !== i))) return false
  return p.days === undefined ? r.at > 0 : r.at === 0
}
function recoveryEntries(list) {
  if (!Array.isArray(list)) return []
  return list.slice(0, 80).map((r, i) => ({
    id: "recovery_" + i, owner: "", state: "pending", recoveryOnly: true,
    title: r && typeof r.title === "string" ? r.title.slice(0, 80) : "损坏的提醒记录 " + (i + 1),
    summary: r && typeof r.summary === "string" ? r.summary.slice(0, 120) : "原始记录已保留，请在系统闹钟中逐项核对",
    payload: {message: r && r.payload && typeof r.payload.message === "string" ? r.payload.message.slice(0, 20) : "未知，请核对所有相关闹钟"}
  }))
}
// One app-owned service serializes journal changes even after stopping a native wait.
export function createReminderService(env) {
  let seq = 0, starting = false, waiting = null, journalBusy = false
  const jobs = [], listeners = []
  function subscribe(fn) {
    listeners.push(fn)
    return () => {
      const i = listeners.indexOf(fn)
      if (i >= 0) listeners.splice(i, 1)
    }
  }
  function changed() {
    listeners.slice().forEach((fn) => { try { fn() } catch (e) { /* page already gone */ } })
  }
  function read(cb) {
    let called = false
    const done = (ok, list) => { if (!called) { called = true; cb(ok, list || []) } }
    try {
      env.storage.get({key: ALARM_LOG_KEY, default: "[]", success(raw) {
        let list
        try { list = JSON.parse(raw || "[]") } catch (e) { return done(false) }
        if (!Array.isArray(list) || list.some((r, i) => !validAlarmRecord(r) || list.slice(0, i).some((x) => x.id === r.id))) return done(false, recoveryEntries(list))
        done(true, list)
      }, fail() { done(false) }})
    } catch (e) { done(false) }
  }
  function change(reducer, cb) { jobs.push({reducer, cb}); drain() }
  function drain() {
    if (journalBusy || !jobs.length) return
    journalBusy = true
    const job = jobs.shift()
    let ended = false
    const finish = (ok, result) => {
      if (ended) return
      ended = true; journalBusy = false
      try { job.cb(ok, result || {}) } finally { drain() }
    }
    read((ok, list) => {
      if (!ok) return finish(false, {reason: "提醒记录读取失败或损坏，未覆盖原数据"})
      let result
      try { result = job.reducer(list) } catch (e) { return finish(false, {reason: "提醒记录修改失败"}) }
      if (!result.list) return finish(false, result)
      try { env.storage.set({key: ALARM_LOG_KEY, value: JSON.stringify(result.list), success() { finish(true, result) }, fail() { finish(false, {reason: "提醒记录保存失败"}) }}) }
      catch (e) { finish(false, {reason: "提醒记录保存失败"}) }
    })
  }
  function probe() {
    try {
      const a = env.loadAlarm()
      if (!a || typeof a.getProvider !== "function" || typeof a.setAlarm !== "function") return {available: false, reason: "设备未提供原生闹钟接口；仅保存事项，不会后台提醒"}
      const provider = a.getProvider()
      if (typeof provider !== "string" || !provider.trim()) return {available: false, reason: "系统闹钟服务不可用；仅保存事项，不会后台提醒"}
      return {available: true, provider, reason: "检测到系统闹钟服务；创建仍需系统确认，熄屏振动请实机验证"}
    } catch (e) { return {available: false, reason: "当前固件不支持系统闹钟；仅保存事项，不会后台提醒"} }
  }
  function submit(owner, title, config, cb, canPresent) {
    if (starting || waiting) return cb({ok: false, reason: "正在处理系统确认，请勿重复操作"})
    if (typeof owner !== "string" || !owner) return cb({ok: false, reason: "事项标识无效"})
    const plan = planAlarm(config, title, env.now())
    if (!plan.ok) return cb(plan)
    const capability = probe()
    if (!capability.available) return cb({ok: false, reason: capability.reason})
    starting = true
    const record = {id: "", owner, title: String(title || "事项提醒"), state: "pending", submittedAt: env.now(), at: plan.at, summary: plan.summary, payload: plan.payload}
    const attempt = {settled: false, notified: false, notify(result) { if (!attempt.notified) { attempt.notified = true; const listener = cb; cb = null; listener(result) } }}
    change((list) => {
      if (list.some((r) => r.owner === owner && activeAlarm(r))) return {reason: "已有系统闹钟或结果不明的提交；请先在系统中移除，并在提醒记录中确认"}
      // Capacity counts only active reminders. Cleared requests may never call back.
      const keep = list.filter(activeAlarm)
      // A plugin replacement can give the same alarm a new owner ID.
      const p = plan.payload
      const match = keep.find((r) => r.payload.message === p.message && r.payload.hour === p.hour &&
        r.payload.minute === p.minute && (r.payload.days || []).slice().sort().join(",") === (p.days || []).join(","))
      if (match) return {reason: "已有同名同时间同周期记录：" + match.title + "。请先核对旧闹钟，其他事项请改短名"}
      do { record.id = "al_" + record.submittedAt + "_" + (++seq) } while (list.some((r) => r.id === record.id))
      if (keep.length >= 40) return {reason: "待核对提醒记录已满 40 条，请先核对系统闹钟"}
      return {list: keep.concat(list.filter((r) => !activeAlarm(r)).slice(-10), [record])}
    }, (saved, result) => {
      starting = false
      if (!saved) return attempt.notify({ok: false, reason: result.reason + "，未调用系统闹钟"})
      const fresh = planAlarm(config, title, env.now())
      function settle(state, reason, timeUnverified) {
        if (attempt.settled) return
        attempt.settled = true
        if (waiting === attempt) waiting = null
        change((list) => {
          let r = list.find((x) => x.id === record.id)
          const afterConfirmation = !r || r.state === "cleared"
          // A definite refusal never needs reconciliation, even after history eviction.
          if (afterConfirmation && state === "rejected") return {list}
          if (!r) {
            // A cleared record may have aged out of the ten-entry history. Restore
            // its immutable snapshot for reconciliation without scheduling again.
            r = Object.assign({}, record)
            list = list.filter(activeAlarm).concat(list.filter((x) => !activeAlarm(x)).slice(-9), [r])
          }
          r.state = afterConfirmation ? "pending" : state
          if (timeUnverified || afterConfirmation) r.timeUnverified = true
          return {list, uncertain: !!timeUnverified || afterConfirmation}
        }, (stored, result) => {
          changed()
          attempt.notify({ok: stored && state === "accepted" && !result.uncertain, reason: stored ? (result.uncertain && !timeUnverified ? "收到已清理请求的迟到结果，请重新核对系统闹钟，勿重复提交" : reason) : "系统结果记录失败，状态不明；请检查系统闹钟，勿重复提交"})
        })
      }
      if (!fresh.ok) return settle("rejected", fresh.reason)
      if (fresh.at !== plan.at || fresh.offset !== plan.offset) return settle("rejected", "时区已变化，请核对时间后重新提交")
      const visible = !canPresent || canPresent()
      canPresent = null
      if (!visible) return settle("rejected", "已离开页面，未提交系统闹钟")
      waiting = attempt
      try {
        env.loadAlarm().setAlarm(Object.assign({}, plan.payload, {
          success() {
            const now = env.now()
            const late = record.at > 0 && now >= record.at
            const current = planAlarm(config, title, now)
            if (!late && (!current.ok || current.at !== plan.at || current.offset !== plan.offset)) {
              return settle("pending", "确认期间设备时间或时区已变化，请核对系统闹钟", true)
            }
            settle(late ? "pending" : "accepted", late ? "系统确认已跨过提醒分钟，时间待核对；请检查系统闹钟，勿重复提交" : "系统已接受闹钟，请核对名称、时刻和振动；退出应用后由系统执行", late)
          },
          fail(data, code) {
            const n = Number(code || (data && data.code))
            settle(n === 201 || n === 202 ? "rejected" : "pending", n === 201 ? "你拒绝了系统确认，未创建提醒" : n === 202 ? "系统拒绝闹钟参数，未创建提醒" : "系统创建结果不明（" + (n || "未知错误") + "），请核对系统闹钟，勿重复提交")
          }
        }))
      } catch (e) {
        if (!attempt.settled) { attempt.settled = true; if (waiting === attempt) waiting = null; attempt.notify({ok: false, reason: "系统调用中断，结果不明；请核对系统闹钟后再操作"}) }
      }
    })
  }
  function stopWaiting() {
    if (!waiting) return false
    const attempt = waiting
    waiting = null
    attempt.notify({ok: false, reason: "已停止等待，结果仍不明；可继续本地管理，请核对系统闹钟，勿重复提交"})
    return true
  }
  function confirmRemoved(id, cb) {
    if (starting || waiting) return cb(false)
    change((list) => {
      const r = list.find((x) => x.id === id)
      if (!activeAlarm(r)) return {reason: "记录已处理或不存在"}
      r.state = "cleared"; delete r.timeUnverified; r.confirmedAt = env.now()
      return {list}
    }, (saved) => { if (saved) changed(); cb(saved) })
  }
  return {probe, read, subscribe, submit, stopWaiting, confirmRemoved, isBusy: () => !!(starting || waiting || journalBusy), canStopWaiting: () => !!waiting}
}
