import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'
import * as reminders from '../src/common/engines/reminders.js'
import {createAgendaCoordinator, mergeAgendaDraft, deleteAgendaDraft} from '../src/common/engines/agenda-store-core.js'
import {createReminderService, ALARM_LOG_KEY} from '../src/common/engines/reminder-service-core.js'
const copy = (x) => JSON.parse(JSON.stringify(x))
let passed = 0
async function test(name, fn) { await fn(); passed++; console.log('  PASS:', name) }
function storeRig(asyncIO = false) {
  const db = new Map(), tasks = []
  let failWrites = false, failReads = false, writes = 0
  const post = (fn) => asyncIO ? tasks.push(fn) : fn()
  const storage = {
    get(o) { const raw = db.get(o.key) || o.default; post(() => failReads ? o.fail() : o.success(raw)) },
    set(o) { writes++; post(() => { if (failWrites) return o.fail(); db.set(o.key, o.value); o.success() }) }
  }
  return {db, storage, tasks, flush() { let n = 0; while (tasks.length) { assert.ok(n++ < 1000); tasks.shift()() } },
    get writes() { return writes }, set failWrites(v) { failWrites = v }, set failReads(v) { failReads = v }}
}
function client(app, storage) {
  const ctx = {console, Date, Math, JSON, ...reminders, mergeAgendaDraft, deleteAgendaDraft, createAgendaCoordinator, createReminderService, storage,
    showToast(s) { ctx.messages.push(s) }, messages: [], triggerGC() {}, openGlassIme() {}, consumeGlassIme() {},
    initInterconnect() {}, subscribeSyncState: () => () => {}, vibrateShort() {}, vibrateLong() {},
    router: {push() {}}, trackScroll() {}, touchScroll() {}, hideScroll() {}, restoreScroll() {}, cancelScrollRestore() {}}
  vm.createContext(ctx)
  const wrapper = fs.readFileSync('src/common/utils/agenda-store.js', 'utf8').replace(/^import .*$/gm, '').replace(/export /g, '')
  vm.runInContext('(function(){' + wrapper + ';Object.assign(this, {bindAgendaStore,loadAgenda,mutateAgenda,replaceAgenda});}).call(this)', ctx)
  ctx.bindAgendaStore({$app: {$def: app}})
  ctx.bindReminderService = () => {}
  ctx.reminderService = app._sbReminders
  return ctx
}
function page(name, ctx, app, params = {}) {
  const src = fs.readFileSync(`src/pages/${name}/${name}.ux`, 'utf8').match(/<script>([\s\S]*?)<\/script>/)[1].replace(/^import .*$/gm, '').replace('export default', 'page =')
  vm.runInContext(src, ctx)
  const def = ctx.page, p = Object.assign({}, copy(def.private), def.public, params, {$app: {$def: app}})
  for (const [k, f] of Object.entries(def)) if (typeof f === 'function') p[k] = f.bind(p)
  p.onInit(); p.onShow(); return p
}
function setup(asyncIO = false) {
  const io = storeRig(asyncIO), now = Date.now()
  io.db.set('sb_v1_todos', JSON.stringify([{id: 'a', text: '取快递', done: false, reminder: reminders.defaultReminder(now)}]))
  const calls = [], native = {getProvider: () => 'xiaomi', setAlarm(o) { calls.push(o) }}
  const app = {_sbAgenda: createAgendaCoordinator(io.storage), _sbReminders: createReminderService({storage: io.storage, now: () => Date.now(), loadAlarm: () => native})}
  const ctx = client(app, io.storage), p = page('agenda', ctx, app, {kind: 'todo'})
  io.flush()
  const ai = client(app, io.storage)
  vm.runInContext(fs.readFileSync('src/common/utils/ai-agent.js', 'utf8').replace(/^import .*$/gm, '').replace(/export /g, ''), ai)
  const plugin = client(app, io.storage), ic = fs.readFileSync('src/common/utils/interconnect.js', 'utf8')
  plugin.BACKUP_KEYS = ['todos']
  vm.runInContext(ic.slice(ic.indexOf('function applyIncomingPayload(')), plugin)
  return {io, app, ctx, p, ai, plugin, calls, get list() { return JSON.parse(io.db.get('sb_v1_todos')) }}
}
await test('异步存储+独立页面VM：插件写入排队，编辑保存不丢新事项', () => {
  const a = setup(true); a.p.editItem('a'); a.p.draft.note = '新备注'; a.p.saveOnly()
  let pluginDone = false
  a.plugin.applyIncomingPayload('todo', '', {items: ['插件新待办']}, (ok) => { assert.equal(ok, true); pluginDone = true })
  assert.equal(pluginDone, false)
  a.io.flush()
  assert.equal(pluginDone, true); assert.equal(a.list.length, 2)
  assert.equal(a.list.find((x) => x.id === 'a').note, '新备注')
  assert.ok(a.list.some((x) => x.text === '插件新待办'))
})
await test('AI完成与编辑备注交错：保留最新完成状态，不提交已完成待办的闹钟', () => {
  const a = setup(true); a.p.editItem('a')
  a.ai.executeAgentActions([{op: 'done_todo', text: '取快递'}], () => {})
  a.io.flush(); assert.equal(a.list[0].done, true)
  a.p.draft.note = '保留备注'; a.p.saveAndSubmit(); a.io.flush()
  assert.equal(a.list[0].done, true); assert.equal(a.list[0].note, '保留备注'); assert.equal(a.calls.length, 0)
  assert.match(a.ctx.messages.at(-1), /其他入口完成/)
})
await test('编辑同一字段冲突及删除冲突拒绝写回；无关字段自动合并', () => {
  const a = setup(); a.p.editItem('a'); a.p.draft.text = '本地标题'
  a.app._sbAgenda.mutate('todos', (list) => ({list: list.map((x) => ({...x, text: '远端标题'}))}), () => {})
  a.p.saveOnly(); assert.equal(a.list[0].text, '远端标题'); assert.match(a.ctx.messages.at(-1), /冲突/)
  a.p.deleteItem(); a.p.deleteItem(); assert.equal(a.list.length, 1)
  a.p.editItem('a'); a.p.draft.note = '新备注'
  a.ai.executeAgentActions([{op: 'done_todo', text: '远端标题'}], () => {})
  a.p.saveOnly(); assert.equal(a.list[0].done, true); assert.equal(a.list[0].note, '新备注')
  assert.ok(a.list[0]._rev >= 3)
})
await test('原待办页删除/清理/勾选写失败：数据、页面和成功提示均不改变', () => {
  const a = setup(), ctx = client(a.app, a.io.storage), p = page('todo', ctx, a.app)
  a.io.failWrites = true
  p.toggleTodo(p.items[0]); assert.equal(p.items[0].done, false); assert.equal(a.list[0].done, false)
  p.deleteTodo(p.items[0]); p.deleteTodo(p.items[0]); assert.equal(p.items.length, 1); assert.equal(a.list.length, 1)
  assert.match(ctx.messages.at(-1), /失败/); assert.doesNotMatch(ctx.messages.at(-1), /已删除/)
  a.io.failWrites = false; p.toggleTodo(p.items[0]); assert.equal(p.items[0].done, true)
  a.io.failWrites = true; p.clearDone(); assert.equal(p.items.length, 1); assert.equal(a.list.length, 1); assert.match(ctx.messages.at(-1), /失败/)
})
await test('异步写入未成功前不显示删除成功；队列在写失败后继续工作', () => {
  const a = setup(true), ctx = client(a.app, a.io.storage), p = page('todo', ctx, a.app); a.io.flush()
  p.deleteTodo(p.items[0]); p.deleteTodo(p.items[0]); assert.equal(p.items.length, 1)
  a.io.failWrites = true; a.io.flush(); assert.equal(p.items.length, 1)
  a.io.failWrites = false; p.deleteTodo(p.items[0]); p.deleteTodo(p.items[0]); a.io.flush(); assert.equal(p.items.length, 0)
})
await test('AI与插件写失败不返回成功；满40项的AI添加不丢弃旧待办', () => {
  const a = setup(); a.io.failWrites = true
  let answer
  a.ai.executeAgentActions([{op: 'done_todo', text: '取快递'}], (r) => { answer = r })
  assert.equal(answer.count, 0); assert.equal(a.list[0].done, false)
  a.plugin.applyIncomingPayload('todo', '', {items: ['新事项']}, (ok) => { assert.equal(ok, false) })
  a.io.failWrites = false
  const full = Array.from({length: 40}, (_, i) => ({id: 't' + i, text: '旧事项' + i, done: false}))
  a.io.db.set('sb_v1_todos', JSON.stringify(full))
  a.ai.executeAgentActions([{op: 'add_todo', text: '新事项'}], (r) => { assert.equal(r.count, 0) })
  assert.deepEqual(a.list, full)
})
await test('插件replace与编辑保存串行：不复活已删除事项；读取损坏时不覆盖', () => {
  const a = setup(true); a.p.editItem('a')
  a.plugin.applyIncomingPayload('todo', '', {mode: 'replace', items: ['替换事项']}, () => {})
  a.p.draft.note = '旧草稿'; a.p.saveOnly(); a.io.flush()
  assert.equal(a.list.length, 1); assert.equal(a.list[0].text, '替换事项'); assert.match(a.ctx.messages.at(-1), /删除/)
  a.io.db.set('sb_v1_todos', 'broken')
  a.plugin.applyIncomingPayload('todo', '', {items: ['不能覆盖']}, (ok) => assert.equal(ok, false)); a.io.flush()
  assert.equal(a.io.db.get('sb_v1_todos'), 'broken')
})
await test('所有generic interconnect页面传入app上下文；未绑定客户端禁止独立写入', () => {
  for (const dir of fs.readdirSync('src/pages')) {
    const file = `src/pages/${dir}/${dir}.ux`
    if (!fs.existsSync(file)) continue
    const src = fs.readFileSync(file, 'utf8')
    if (src.includes('from "../../common/utils/interconnect"')) assert.doesNotMatch(src, /initInterconnect\(true\)/, file)
  }
  const ctx = client({}, storeRig().storage)
  ctx.mutateAgenda('todo', () => ({list: []}), (ok) => assert.equal(ok, false))
})
await test('损坏journal完整校验与安全渲染：保留核对信息、禁新建、禁清除原记录', () => {
  const a = setup()
  a.p.saveAndSubmit = a.p.saveAndSubmit.bind(a.p)
  const bad = [{id: 'x', owner: 'todo:a', state: 'accepted', title: '取快递', summary: '需要核对', payload: {hour: 10, minute: 30, days: 'bad'}}]
  const raw = JSON.stringify(bad); a.io.db.set(ALARM_LOG_KEY, raw)
  a.p.loadRecords(); assert.equal(a.p.logError, true); assert.equal(a.p.records.length, 1)
  assert.equal(a.p.records[0].title, '取快递'); assert.equal(a.p.records[0].active, false)
  let result; a.app._sbReminders.submit('todo:b', '新事项', reminders.defaultReminder(Date.now()), (r) => { result = r })
  assert.equal(result.ok, false); assert.equal(a.calls.length, 0)
  a.app._sbReminders.confirmRemoved('x', (ok) => assert.equal(ok, false)); assert.equal(a.io.db.get(ALARM_LOG_KEY), raw)
})
await test('损坏payload字段矩阵、重复ID、时间戳和说明字段均被拦截', () => {
  const base = {id: 'x', owner: 'todo:a', state: 'accepted', title: '待办', summary: '今天', submittedAt: Date.now(), at: Date.now() + 60000, payload: {hour: 10, minute: 30, message: '待办', vibrate: true}}
  for (const patch of [{payload: {...base.payload, days: 'bad'}}, {payload: {...base.payload, hour: 24}}, {payload: {...base.payload, minute: 1.1}}, {payload: {...base.payload, days: [0, 0]}}, {payload: {...base.payload, message: 5}}, {payload: null}, {submittedAt: 'bad'}, {at: null}, {title: null}, {summary: []}]) {
    const io = storeRig(), raw = JSON.stringify([{...base, ...patch}]); io.db.set(ALARM_LOG_KEY, raw)
    const s = createReminderService({storage: io.storage, loadAlarm() { throw Error('must not invoke') }, now: () => Date.now()})
    s.read((ok) => assert.equal(ok, false)); assert.equal(io.db.get(ALARM_LOG_KEY), raw)
  }
  const io = storeRig(); io.db.set(ALARM_LOG_KEY, JSON.stringify([base, base]))
  createReminderService({storage: io.storage}).read((ok) => assert.equal(ok, false))
})
await test('停止等待释放页面本地管理，保留pending；迟到成功不覆盖后来记录', () => {
  const a = setup(); a.p.editItem('a'); a.p.saveAndSubmit()
  assert.equal(a.p.busy, true); assert.equal(a.calls.length, 1)
  a.p.stopWaiting(); assert.equal(a.p.busy, false); assert.equal(a.p.editing, false)
  let result; a.app._sbReminders.submit('todo:a', '重复', reminders.defaultReminder(Date.now()), (r) => { result = r }); assert.equal(result.ok, false)
  a.p.editItem('a'); a.p.draft.note = '本地继续编辑'; a.p.saveOnly(); assert.equal(a.list[0].note, '本地继续编辑')
  a.app._sbReminders.submit('todo:b', '另一个待办', reminders.defaultReminder(Date.now()), () => {}); assert.equal(a.calls.length, 2)
  a.calls[0].success()
  assert.equal(a.p.busy, false); assert.equal(a.p.draft.note, '本地继续编辑')
  a.calls[1].success()
  const log = JSON.parse(a.io.db.get(ALARM_LOG_KEY)); assert.equal(log.length, 2); assert.ok(log.every((r) => r.state === 'accepted'))
})
await test('人工核对后收到旧迟到回调：重新标为待核对，不复活accepted或重复创建', () => {
  const a = setup(); a.p.editItem('a'); a.p.saveAndSubmit(); a.p.stopWaiting()
  const id = JSON.parse(a.io.db.get(ALARM_LOG_KEY))[0].id
  a.app._sbReminders.confirmRemoved(id, (ok) => assert.equal(ok, true))
  a.calls[0].success()
  const r = JSON.parse(a.io.db.get(ALARM_LOG_KEY))[0]
  assert.equal(r.state, 'pending'); assert.equal(r.timeUnverified, true); assert.equal(a.calls.length, 1)
})
await test('一次提醒确认跨过分钟：时间待核对，不虚报成功，不自动补建', () => {
  const io = storeRig(); let now = new Date(2026, 11, 25, 10).getTime(), pending, answer
  const s = createReminderService({storage: io.storage, now: () => now, loadAlarm: () => ({getProvider: () => 'xiaomi', setAlarm(o) { pending = o }})})
  s.submit('todo:a', '待办:取快递', {...reminders.defaultReminder(now), hour: 10, minute: 1}, (r) => { answer = r })
  now += 2 * 60000; pending.success()
  assert.equal(answer.ok, false); assert.match(answer.reason, /跨过提醒分钟/)
  const r = JSON.parse(io.db.get(ALARM_LOG_KEY))[0]
  assert.equal(r.state, 'pending'); assert.equal(r.timeUnverified, true); assert.match(reminders.alarmStateText(r), /时间待核对/)
})
await test('待办备份还原与编辑通过同一队列：保留还原数据，旧草稿不能复活', () => {
  const a = setup(true); a.p.editItem('a')
  let restored = false
  a.plugin.applyIncomingPayload('restore', '', {todos: [{id: 'restored', text: '还原事项', done: false}]}, (ok) => { restored = ok })
  a.p.draft.note = '过期编辑'; a.p.saveOnly(); a.io.flush()
  assert.equal(restored, true); assert.equal(a.list.length, 1); assert.equal(a.list[0].id, 'restored')
  assert.match(a.ctx.messages.at(-1), /删除/)
})
await test('提交页销毁后重新进入：同一应用服务提供停止等待，迟到回调不操作已销毁页面', () => {
  const a = setup(); a.p.editItem('a'); a.p.saveAndSubmit(); a.p.onDestroy()
  const ctx = client(a.app, a.io.storage), reopened = page('agenda', ctx, a.app, {kind: 'todo'})
  assert.equal(reopened.awaitingReminder, true)
  reopened.stopWaiting(); assert.equal(reopened.busy, false); assert.equal(reopened.awaitingReminder, false)
  reopened.editItem('a'); reopened.draft.note = '重进后编辑'; reopened.saveOnly()
  assert.equal(a.list[0].note, '重进后编辑')
  a.calls[0].success(); assert.equal(reopened.busy, false); assert.equal(reopened.draft.note, '重进后编辑')
})
await test('异步journal：停止等待后两次迟到结果串行更新，不丢记录，不重复通知页面', () => {
  const a = setup(true); a.p.editItem('a'); a.p.saveAndSubmit(); a.io.flush(); a.p.stopWaiting(); a.io.flush()
  let answered = 0
  a.app._sbReminders.submit('todo:b', '第二项', reminders.defaultReminder(Date.now()), () => { answered++ }); a.io.flush()
  a.calls[0].success(); a.calls[1].success(); a.calls[0].fail({}, 201)
  a.io.flush()
  const log = JSON.parse(a.io.db.get(ALARM_LOG_KEY))
  assert.equal(log.length, 2); assert.ok(log.every((r) => r.state === 'accepted')); assert.equal(answered, 1)
})
await test('无回调请求人工清理后释放容量：连续45次可提交，不需要重启', () => {
  const a = setup(), s = a.app._sbReminders
  for (let i = 0; i < 45; i++) {
    s.submit('todo:a', '重复核对', reminders.defaultReminder(Date.now()), () => {})
    assert.equal(a.calls.length, i + 1, 'cleared attempts must not consume active capacity')
    assert.equal(s.stopWaiting(), true)
    const log = JSON.parse(a.io.db.get(ALARM_LOG_KEY)), r = log.find((r) => r.state === 'pending')
    assert.ok(r)
    s.confirmRemoved(r.id, (ok) => assert.equal(ok, true))
    const saved = JSON.parse(a.io.db.get(ALARM_LOG_KEY))
    assert.equal(saved.filter(reminders.activeAlarm).length, 0)
    assert.ok(saved.length <= 11, 'cleared callback history must stay bounded')
  }
  s.submit('todo:a', '第46次', reminders.defaultReminder(Date.now()), () => {})
  assert.equal(a.calls.length, 46)
})
await test('已清理凭据被历史裁剪后的迟到回调：恢复核对快照，保留新提醒且不再次创建', () => {
  const a = setup(), s = a.app._sbReminders
  let firstId
  for (let i = 0; i < 15; i++) {
    s.submit('todo:' + i, '待办' + i, reminders.defaultReminder(Date.now()), () => {})
    s.stopWaiting()
    const r = JSON.parse(a.io.db.get(ALARM_LOG_KEY)).find((r) => r.state === 'pending')
    if (!firstId) firstId = r.id
    s.confirmRemoved(r.id, (ok) => assert.equal(ok, true))
  }
  assert.ok(!JSON.parse(a.io.db.get(ALARM_LOG_KEY)).some((r) => r.id === firstId))
  s.submit('todo:new', '新提醒', reminders.defaultReminder(Date.now()), () => {})
  const count = a.calls.length
  a.calls[0].success()
  const log = JSON.parse(a.io.db.get(ALARM_LOG_KEY)), old = log.find((r) => r.id === firstId)
  assert.equal(old.state, 'pending'); assert.equal(old.timeUnverified, true)
  assert.ok(log.some((r) => r.owner === 'todo:new' && r.state === 'pending')); assert.equal(a.calls.length, count)
  a.calls[0].success(); assert.equal(JSON.parse(a.io.db.get(ALARM_LOG_KEY)).filter((r) => r.id === firstId).length, 1)
})
console.log(`\nALL ${passed} REVIEW REGRESSION TESTS PASSED`)
