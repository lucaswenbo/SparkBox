import {planAlarm, activeAlarm} from "./reminders.js"

export const ALARM_LOG_KEY = "sb_v1_agenda_alarm_log"
// Strict storage reads: never replace a journal after an I/O error or corrupt JSON.
export function createReminderService(env) {
  let busy = false, seq = 0
  function read(cb) {
    let called = false
    const done = (ok, list) => { if (!called) { called = true; cb(ok, list || []) } }
    try {
      env.storage.get({key: ALARM_LOG_KEY, default: "[]", success(raw) {
        try {
          const list = JSON.parse(raw || "[]")
          if (!Array.isArray(list) || list.some((r) => !r || typeof r.id !== "string" || typeof r.owner !== "string" || ["pending", "accepted", "rejected", "cleared"].indexOf(r.state) < 0)) return done(false)
          done(true, list)
        } catch (e) { done(false) }
      }, fail() { done(false) }})
    } catch (e) { done(false) }
  }
  function write(list, cb) {
    let called = false
    const done = (ok) => { if (!called) { called = true; cb(ok) } }
    try { env.storage.set({key: ALARM_LOG_KEY, value: JSON.stringify(list), success() { done(true) }, fail() { done(false) }}) }
    catch (e) { done(false) }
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
  function submit(owner, title, config, cb) {
    if (busy) return cb({ok: false, reason: "正在处理系统确认，请勿重复操作"})
    if (typeof owner !== "string" || !owner) return cb({ok: false, reason: "事项标识无效"})
    const plan = planAlarm(config, title, env.now())
    if (!plan.ok) return cb(plan)
    const capability = probe()
    if (!capability.available) return cb({ok: false, reason: capability.reason})
    busy = true
    const finish = (result) => { busy = false; cb(result) }
    read((ok, list) => {
      if (!ok) return finish({ok: false, reason: "提醒记录读取失败，未调用系统闹钟"})
      if (list.some((r) => r.owner === owner && activeAlarm(r))) return finish({ok: false, reason: "已有系统闹钟或结果不明的提交；请先在系统中移除，并在提醒记录中确认"})
      const keep = list.filter(activeAlarm)
      if (keep.length >= 40) return finish({ok: false, reason: "待核对提醒记录已满 40 条，请先核对系统闹钟"})
      const record = {id: "al_" + env.now() + "_" + (++seq), owner, title: String(title).slice(0, 48), state: "pending", submittedAt: env.now(), at: plan.at, summary: plan.summary, payload: plan.payload}
      const next = keep.concat(list.filter((r) => !activeAlarm(r)).slice(-10), [record])
      // Persist intent BEFORE invoking a non-cancellable external side effect.
      write(next, (saved) => {
        if (!saved) return finish({ok: false, reason: "提醒记录保存失败，未调用系统闹钟"})
        // The storage operation/dialog may have crossed a minute boundary.
        const fresh = planAlarm(config, title, env.now())
        let settled = false
        function settle(state, reason) {
          if (settled) return
          settled = true
          record.state = state
          write(next, (stored) => finish({ok: state === "accepted" && stored, reason: stored ? reason : "系统结果记录失败，状态不明；请检查系统闹钟，勿重复提交"}))
        }
        if (!fresh.ok) return settle("rejected", fresh.reason)
        try {
          env.loadAlarm().setAlarm(Object.assign({}, plan.payload, {
            success() { settle("accepted", "系统已接受闹钟，请核对名称、时刻和振动；退出应用后由系统执行") },
            fail(data, code) {
              const n = Number(code || (data && data.code))
              settle(n === 201 || n === 202 ? "rejected" : "pending", n === 201 ? "你拒绝了系统确认，未创建提醒" : n === 202 ? "系统拒绝闹钟参数，未创建提醒" : "系统创建结果不明（" + (n || "未知错误") + "），请核对系统闹钟，勿重复提交")
            }
          }))
        } catch (e) {
          // A throwing bridge may already have forwarded the request; leave pending.
          if (!settled) { settled = true; finish({ok: false, reason: "系统调用中断，结果不明；请核对系统闹钟后再操作"}) }
        }
      })
    })
  }
  function confirmRemoved(id, cb) {
    if (busy) return cb(false)
    busy = true
    read((ok, list) => {
      if (!ok) { busy = false; return cb(false) }
      const r = list.filter((x) => x.id === id)[0]
      if (!r) { busy = false; return cb(false) }
      // This is a user assertion, NOT a native cancel call.
      r.state = "cleared"
      r.confirmedAt = env.now()
      write(list, (saved) => { busy = false; cb(saved) })
    })
  }
  return {probe, read, submit, confirmRemoved, isBusy: () => busy}
}
