import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'
import {alarmMessage, planAlarm, defaultReminder, parseLocalDate, localDate, validateReminder, reminderSummary, activeAlarm} from '../src/common/engines/reminders.js'
import {createAgendaCoordinator, mergeAgendaDraft, deleteAgendaDraft} from "../src/common/engines/agenda-store-core.js"
import {createReminderService, ALARM_LOG_KEY} from '../src/common/engines/reminder-service-core.js'

let passed = 0
async function test(name, run) { await run(); passed++; console.log('  PASS:', name) }
const now = new Date(2026, 11, 25, 10, 0).getTime()
const config = (patch = {}) => Object.assign(defaultReminder(now), patch)
const plan = (r, n = now) => planAlarm(r, '取快递并带钥匙门禁卡', n)
const submit = (s, r = config(), owner = 'todo:1') => new Promise((resolve) => s.submit(owner, '取快递', r, resolve))
const read = (s) => new Promise((resolve) => s.read((ok, list) => resolve({ok, list})))
function rig(options = {}) {
  const db = new Map(), calls = [], writes = []
  let writeCount = 0
  const storage = {
    get(o) { if (options.readFail) return o.fail(); o.success(db.get(o.key) || o.default) },
    set(o) {
      writes.push(o.value); writeCount++
      if (options.writeFailAt === writeCount) return o.fail()
      db.set(o.key, o.value); o.success()
    }
  }
  const native = {
    getProvider() { if (options.providerThrow) throw Error('missing'); return options.provider === undefined ? 'xiaomi' : options.provider },
    setAlarm(o) {
      calls.push(o)
      assert.equal(JSON.parse(db.get(ALARM_LOG_KEY)).at(-1).state, 'pending', 'journal must precede native side effect')
      if (options.behavior === 'throw') throw Error('bridge interrupted')
      if (options.behavior === 'none') return
      if (options.behavior === 'reject') return o.fail({}, options.code || 201)
      o.success()
      if (options.behavior === 'duplicate') { o.success(); o.fail({}, 201) }
    }
  }
  const env = {storage, loadAlarm() { if (options.noModule) throw Error('unavailable'); return native }, now: () => options.now ? options.now() : now}
  return {service: createReminderService(env), db, calls, writes, env}
}

await test('严格本地日期：闰年、月份边界、无效日期不被自动滚动', () => {
  assert.ok(parseLocalDate('2028-02-29'))
  for (const d of ['2026-02-29', '2026-02-30', '2026-13-01', '2026-01-32', '2026-2-01', '1999-12-31', '2100-01-01']) assert.equal(parseLocalDate(d), null)
  assert.equal(localDate(new Date(2026, 11, 31)), '2026-12-31')
  assert.equal(defaultReminder(new Date(2026, 11, 31, 23, 55).getTime()).date, '2027-01-01')
})
await test('一次闹钟仅允许下一次时刻；绝不丢弃远期日期', () => {
  const p = plan(config())
  assert.equal(p.ok, true)
  assert.equal(p.payload.vibrate, true)
  assert.equal(Object.hasOwn(p.payload, 'days'), false)
  assert.equal(Array.from(p.payload.message).length, 10)
  assert.equal(plan(config({date: '2026-12-27'})).ok, false)
  assert.equal(plan(config({date: '2026-12-26', hour: 9, minute: 0})).ok, true)
  assert.equal(plan(config({date: '2026-12-26', hour: 11, minute: 0})).ok, false)
  assert.equal(plan(config({hour: 10, minute: 0})).ok, false)
  assert.equal(plan(config({hour: 9})).ok, false)
})
await test('提前提醒：提前量已过、跨午夜、跨年与指定日期限制', () => {
  assert.equal(plan(config({lead: 15})).ok, false)
  const n = new Date(2026, 11, 31, 22).getTime()
  const p = plan(config({date: '2027-01-01', hour: 0, minute: 10, lead: 30}), n)
  assert.equal(p.ok, true)
  assert.equal(p.payload.hour, 23); assert.equal(p.payload.minute, 40)
  assert.equal(p.at, new Date(2026, 11, 31, 23, 40).getTime())
  assert.equal(plan(config({date: '2027-01-02', hour: 0, minute: 10, lead: 30}), n).ok, false)
})
await test('原生星期以周一为0；提前跨日须轮转周日及工作日', () => {
  const p = plan(config({repeat: 'weekly', weekday: 0, hour: 0, minute: 10, lead: 30}))
  assert.deepEqual(p.payload.days, [6]); assert.equal(p.payload.hour, 23)
  assert.deepEqual(plan(config({repeat: 'weekdays', hour: 0, minute: 10, lead: 30})).payload.days, [0, 1, 2, 3, 6])
  assert.deepEqual(plan(config({repeat: 'weekdays', hour: 10, lead: 30})).payload.days, [0, 1, 2, 3, 4])
  assert.deepEqual(plan(config({repeat: 'daily', hour: 0, lead: 60})).payload.days, [0, 1, 2, 3, 4, 5, 6])
})
await test('错误输入不进入系统桥接', async () => {
  const a = rig()
  for (const patch of [{hour: 24}, {minute: -1}, {minute: 1.5}, {weekday: 7}, {lead: 7}, {repeat: 'monthly'}, {date: 'invalid'}]) {
    assert.ok(validateReminder(config(patch)))
    assert.equal((await submit(a.service, config(patch))).ok, false)
  }
  assert.equal(a.calls.length, 0)
  assert.equal(reminderSummary(null), '未设置提醒时间')
})
await test('无模块、空provider、抛错、不支持方法均保守降级；检测不创建闹钟', async () => {
  for (const option of [{noModule: true}, {provider: ''}, {providerThrow: true}]) {
    const a = rig(option)
    assert.equal(a.service.probe().available, false)
    assert.equal((await submit(a.service)).ok, false)
    assert.equal(a.calls.length, 0)
  }
  const a = rig(); delete a.env.loadAlarm().setAlarm
  assert.equal(a.service.probe().available, false)
})
await test('系统确认成功、重复回调与防重复提交', async () => {
  const a = rig({behavior: 'duplicate'})
  assert.equal((await submit(a.service)).ok, true)
  assert.equal(a.calls.length, 1); assert.equal(a.writes.length, 2)
  assert.equal((await read(a.service)).list[0].state, 'accepted')
  assert.equal((await submit(a.service)).ok, false)
  assert.equal(a.calls.length, 1)
})
await test('用户拒绝/参数错误不显示成功；允许明确失败后的重试', async () => {
  for (const code of [201, 202]) {
    const a = rig({behavior: 'reject', code})
    assert.equal((await submit(a.service)).ok, false)
    assert.equal((await read(a.service)).list[0].state, 'rejected')
    await submit(a.service)
    assert.equal(a.calls.length, 2)
  }
})
await test('I/O、未知错误与桥接中断保留不明结果并阻止重试', async () => {
  for (const options of [{behavior: 'reject', code: 300}, {behavior: 'reject', code: 500}, {behavior: 'throw'}]) {
    const a = rig(options)
    assert.equal((await submit(a.service)).ok, false)
    assert.equal((await read(a.service)).list[0].state, 'pending')
    assert.equal((await submit(a.service)).ok, false)
    assert.equal(a.calls.length, 1)
  }
})
await test('没有回调与应用重启：pending凭据不丢失，不自动补建', async () => {
  const a = rig({behavior: 'none'})
  let returned = false
  a.service.submit('todo:1', '事项', config(), () => { returned = true })
  assert.equal(returned, false)
  assert.equal(a.service.isBusy(), true)
  assert.equal((await submit(a.service)).ok, false)
  const restarted = createReminderService(a.env)
  assert.equal((await submit(restarted)).ok, false)
  assert.equal(a.calls.length, 1)
})
await test('记录读取失败、损坏与预写失败时不调用原生接口', async () => {
  for (const options of [{readFail: true}, {writeFailAt: 1}]) {
    const a = rig(options)
    assert.equal((await submit(a.service)).ok, false)
    assert.equal(a.calls.length, 0)
  }
  for (const raw of ['broken', '{}', '[null]', '[{"id":"x","owner":"todo:1","state":"unknown"}]']) {
    const a = rig(); a.db.set(ALARM_LOG_KEY, raw)
    assert.equal((await submit(a.service)).ok, false)
    assert.equal(a.calls.length, 0)
  }
})
await test('系统接受后写失败：pending保留，禁止重复安排', async () => {
  const a = rig({writeFailAt: 2})
  assert.equal((await submit(a.service)).ok, false)
  assert.equal((await read(a.service)).list[0].state, 'pending')
  assert.equal((await submit(a.service)).ok, false)
  assert.equal(a.calls.length, 1)
})
await test('人工确认只更新凭据，不调用取消接口；可在核对后新建', async () => {
  const a = rig(); await submit(a.service)
  const r = (await read(a.service)).list[0]
  assert.equal(await new Promise((resolve) => a.service.confirmRemoved(r.id, resolve)), true)
  assert.equal(activeAlarm((await read(a.service)).list[0]), false)
  assert.equal((await submit(a.service)).ok, true)
  assert.equal(a.calls.length, 2)
})
await test('未处理记录限制与不同事项互不覆盖', async () => {
  const a = rig()
  for (let i = 0; i < 40; i++) assert.equal((await submit(a.service, config({minute: i + 1}), 'schedule:' + i)).ok, true)
  assert.equal((await submit(a.service, config({minute: 41}), 'schedule:40')).ok, false)
  assert.equal((await read(a.service)).list.length, 40)
})
await test('预写跨越提醒时刻时中止提交', async () => {
  let n = now
  const a = rig({now: () => n})
  const original = a.env.storage.set
  a.env.storage.set = (o) => { n = now + 11 * 60000; original(o) }
  assert.equal((await submit(a.service)).ok, false)
  assert.equal(a.calls.length, 0)
})
await test('设备编辑页复用输入法；提醒模块无JS定时器、网络及未经支持的取消接口', () => {
  const ux = fs.readFileSync('src/pages/agenda/agenda.ux', 'utf8')
  assert.ok(ux.includes('openGlassIme'))
  const manifest = JSON.parse(fs.readFileSync('src/manifest.json'))
  assert.ok(manifest.features.some((x) => x.name === 'system.alarm'))
  assert.ok(manifest.router.pages['pages/agenda'])
  for (const f of ['src/common/engines/reminders.js', 'src/common/engines/reminder-service-core.js', 'src/common/utils/reminder-service.js']) {
    const s = fs.readFileSync(f, 'utf8')
    assert.doesNotMatch(s, /setTimeout|setInterval|@system.fetch|cancelAlarm|deleteAlarm|updateAlarm/)
  }
  const registry = fs.readFileSync('src/common/registry.js', 'utf8')
  assert.ok(registry.includes('id: "agenda"'))
})
// Execute page methods against mocked Vela dependencies, testing persistence and IME lifecycle.
function pageRig(params = {}) {
  const ux = fs.readFileSync('src/pages/agenda/agenda.ux', 'utf8')
  const code = ux.match(/<script>([\s\S]*?)<\/script>/)[1].replace(/^import .*$/gm, '').replace('export default', 'page =')
  let list = [], readOk = true, saveOk = true, submitted = 0, toast = '', submittedTitle = ''
  const ime = new Map()
  const coordinator = createAgendaCoordinator({get(o) { readOk ? o.success(JSON.stringify(list)) : o.fail() }, set(o) { if (!saveOk) return o.fail(); list = JSON.parse(o.value); o.success() }})
  const ctx = {Date, Math, JSON, mergeAgendaDraft, deleteAgendaDraft, bindAgendaStore() {}, bindReminderService() {}, REPEAT_OPTIONS: [], WEEK_OPTIONS: [], LEAD_OPTIONS: [], defaultReminder, localDate, parseLocalDate,
    clockText: (h, m) => h + ':' + m, reminderSummary, planAlarm, alarmMessage, activeAlarm, alarmStateText: () => '',
    openGlassIme() {}, consumeGlassIme(t, cb) { if (ime.has(t)) { const s = ime.get(t); ime.delete(t); cb(s) } },
    showToast(s) { toast = s }, triggerGC() {},
    reminderService: {subscribe() {}, canStopWaiting: () => false, probe: () => ({available: true, reason: 'available'}), read(cb) { cb(true, []) }, submit(owner, text, cfg, cb) { submitted++; submittedTitle = text; cb({ok: true, reason: 'accepted'}) }},
    loadAgenda(kind, cb) { coordinator.read(kind, cb) }, mutateAgenda(kind, reducer, cb) { coordinator.mutate(kind, reducer, cb) }
  }
  vm.createContext(ctx); vm.runInContext(code, ctx)
  const p = ctx.page, page = Object.assign({}, p.public, JSON.parse(JSON.stringify(p.private)), params)
  for (const [key, val] of Object.entries(p)) if (typeof val === 'function') page[key] = val.bind(page)
  page.onInit(); page.onShow()
  return {page, ime, get list() { return list }, get submitted() { return submitted }, get submittedTitle() { return submittedTitle }, get toast() { return toast }, set readOk(v) { readOk = v }, set saveOk(v) { saveOk = v }}
}
await test('页面：设备创建、编辑、完成及删除；保存失败不虚报成功', () => {
  const a = pageRig(), p = a.page
  p.newItem(); p.draft.text = '会议'; p.saveOnly()
  assert.equal(a.list.length, 1); assert.equal(a.list[0].text, '会议'); assert.equal(a.submitted, 0)
  const id = a.list[0].id
  p.editItem(id); p.draft.text = '新会议'; p.saveOnly(); assert.equal(a.list[0].text, '新会议')
  p.toggleDone(); assert.equal(a.list[0].done, true)
  a.saveOk = false; p.draft.text = '保存失败'; p.saveOnly(); assert.equal(a.list[0].text, '新会议'); assert.match(a.toast, /失败/)
  a.saveOk = true; p.deleteItem(); assert.equal(a.list.length, 1); p.deleteItem(); assert.equal(a.list.length, 0)
})
await test('页面：输入法返回保留草稿，远期仅保存，保存失败不提交', () => {
  const a = pageRig(), p = a.page
  p.newItem(); a.ime.set('agenda_title', '离线输入'); p.onShow(); assert.equal(p.draft.text, '离线输入')
  p.draft.reminder.date = '2099-12-31'; p.saveAndSubmit(); assert.equal(a.submitted, 0)
  p.saveOnly(); assert.equal(a.list.length, 1)
  p.draft.reminder = defaultReminder(Date.now()); a.saveOk = false; p.saveAndSubmit(); assert.equal(a.submitted, 0)
  a.saveOk = true; p.saveAndSubmit(); assert.equal(a.submitted, 1)
  a.readOk = false; p.draft.text = '禁止覆盖'; p.saveOnly(); assert.notEqual(a.list[0].text, '禁止覆盖')
})
await test('创建入口：携带待办内容直接选时间，输入法往返不重复建草稿', () => {
  const a = pageRig({kind: 'todo', createNew: '1', initialText: '取快递'}), p = a.page
  assert.equal(p.tab, 'todo'); assert.equal(p.editing, true); assert.equal(p.draft.text, '取快递')
  assert.equal(a.list.length, 0)
  p.draft.reminder.hour = 18
  p.onShow(); assert.equal(p.draft.reminder.hour, 18); assert.equal(a.list.length, 0)
  p.draft.reminder = defaultReminder(Date.now()); p.saveAndSubmit()
  assert.equal(a.list.length, 1); assert.equal(a.submitted, 1)
  assert.equal(a.submittedTitle, '待办:取快递')
  assert.equal(p.alarmPreview, '待办:取快递')
})
await test('原待办页：自定义和快捷添加均先选提醒时间，列表区别保存与系统接受', () => {
  const ux = fs.readFileSync('src/pages/todo/todo.ux', 'utf8')
  const code = ux.match(/<script>([\s\S]*?)<\/script>/)[1].replace(/^import .*$/gm, '').replace('export default', 'page =')
  const routes = [], nowConfig = defaultReminder(Date.now())
  const list = [{id: 'a', text: '取快递', done: false, reminder: nowConfig}, {id: 'b', text: '开会', done: false, reminder: nowConfig}]
  let saved = 0
  const ctx = {Date, String, Object, Array, reminderSummary, activeAlarm, alarmStateText: (r) => r.state === 'accepted' ? '系统已接受' : '结果不明',
    router: {push(o) { routes.push(o) }}, bindAgendaStore() {}, bindReminderService() {}, loadAgenda(k, cb) { cb(true, list) }, mutateAgenda() { saved++ },
    reminderService: {subscribe() {}, read(cb) { cb(true, [{id: 'al1', owner: 'todo:a', state: 'accepted'}]) }},
    openGlassIme() {}, consumeGlassIme() {}, initInterconnect() {}, subscribeSyncState: () => () => {},
    vibrateShort() {}, showToast() {}, triggerGC() {}, trackScroll() {}, touchScroll() {}, hideScroll() {}, restoreScroll() {}, cancelScrollRestore() {}}
  vm.createContext(ctx); vm.runInContext(code, ctx)
  const def = ctx.page, p = Object.assign({}, JSON.parse(JSON.stringify(def.private)))
  for (const [key, val] of Object.entries(def)) if (typeof val === 'function') p[key] = val.bind(p)
  p.onInit(); p.onShow()
  p.quickAdd('取快递'); p.quickAdd('自定义待办')
  assert.equal(saved, 0)
  assert.equal(routes.length, 2)
  assert.equal(routes[0].params.createNew, '1'); assert.equal(routes[1].params.initialText, '自定义待办')
  assert.match(p.visibleItems[0].alarmLabel, /系统已接受/)
  assert.match(p.visibleItems[1].alarmLabel, /未提交/)
  assert.ok(p.visibleItems[0].timeLabel.includes(':'))
})
console.log(`\nALL ${passed} REMINDER TESTS PASSED`)
