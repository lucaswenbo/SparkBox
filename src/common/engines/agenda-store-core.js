// All writers use the one coordinator owned by app.ux, including separate page VMs.
const FIELDS = ["text", "note", "done", "reminder"]
const copy = (x) => JSON.parse(JSON.stringify(x))
const value = (x, k) => k === "done" ? !!x[k] : k === "note" ? x[k] || "" : x[k] === undefined ? null : x[k]
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b)
export function validAgendaList(list) {
  return Array.isArray(list) && list.length <= 40 && list.every((x, i) => x && typeof x.id === "string" && x.id && typeof x.text === "string" && !list.slice(0, i).some((y) => y.id === x.id))
}
export function mergeAgendaDraft(list, baseline, draft) {
  const idx = list.findIndex((x) => x.id === draft.id)
  if (!baseline) {
    if (idx >= 0) return {reason: "事项编号冲突，请重新新建"}
    if (list.length >= 40) return {reason: "最多40项，请先清理"}
    return {list: [draft].concat(list), item: draft}
  }
  if (idx < 0) return {reason: "事项已被其他入口删除，请返回列表"}
  const current = list[idx], merged = Object.assign({}, current)
  for (let i = 0; i < FIELDS.length; i++) {
    const k = FIELDS[i], before = value(baseline, k), edited = value(draft, k), latest = value(current, k)
    if (equal(before, edited)) continue
    if (!equal(before, latest) && !equal(edited, latest)) return {reason: "事项已被其他入口修改，同一字段冲突；请返回列表重新编辑"}
    merged[k] = draft[k]
  }
  const next = list.slice(); next[idx] = merged
  return {list: next, item: merged}
}
export function deleteAgendaDraft(list, baseline) {
  const current = list.find((x) => x.id === baseline.id)
  if (current && FIELDS.some((k) => !equal(value(current, k), value(baseline, k)))) return {reason: "事项已被其他入口修改，请重新查看后再删除"}
  return {list: list.filter((x) => x.id !== baseline.id)}
}
export function createAgendaCoordinator(storage) {
  const queues = {}
  function enqueue(key, reducer, cb) {
    const q = queues[key] || (queues[key] = {busy: false, jobs: []})
    q.jobs.push({reducer, cb}); drain(key)
  }
  function drain(key) {
    const q = queues[key]
    if (q.busy || !q.jobs.length) return
    q.busy = true
    const job = q.jobs.shift()
    let finished = false
    const done = (ok, list, result) => {
      if (finished) return
      finished = true; q.busy = false
      try { if (job.cb) job.cb(ok, list || [], result || {}) } finally { drain(key) }
    }
    try {
      storage.get({key: "sb_v1_" + key, default: "[]", success(raw) {
        let list
        try { list = JSON.parse(raw || "[]") } catch (e) { return done(false, [], {reason: "事项数据损坏，未覆盖原数据"}) }
        if (!validAgendaList(list)) return done(false, [], {reason: "事项数据无效，未覆盖原数据"})
        if (!job.reducer) return done(true, list)
        let result
        try { result = job.reducer(copy(list)) } catch (e) { return done(false, list, {reason: "事项修改失败"}) }
        if (!result || !validAgendaList(result.list)) return done(false, list, result || {reason: "事项修改无效"})
        // Record revisions for every producer, even legacy AI/plugin records without _rev.
        const next = result.list.map((x) => {
          const old = list.find((y) => y.id === x.id)
          const changed = !old || FIELDS.some((k) => !equal(value(old, k), value(x, k)))
          return Object.assign({}, x, {_rev: (old && Number(old._rev) || 0) + (changed ? 1 : 0)})
        })
        let serialized
        try { serialized = JSON.stringify(next) } catch (e) { return done(false, list, {reason: "事项序列化失败"}) }
        try { storage.set({key: "sb_v1_" + key, value: serialized, success() {
          if (result.item) result.item = next.find((x) => x.id === result.item.id)
          done(true, next, result)
        }, fail() { done(false, list, {reason: "事项保存失败，未修改列表"}) }}) }
        catch (e) { done(false, list, {reason: "事项保存失败，未修改列表"}) }
      }, fail() { done(false, [], {reason: "事项读取失败，未修改数据"}) }})
    } catch (e) { done(false, [], {reason: "事项存储不可用"}) }
  }
  return {read: (key, cb) => enqueue(key, null, cb), mutate: enqueue}
}
