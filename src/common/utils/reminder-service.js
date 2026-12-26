import storage from "@system.storage"
import {createReminderService} from "../engines/reminder-service-core"
let boundApp = null
// Module resolution stays guarded in the service; no alarm import at module initialization.
function loadAlarm() { return require("@system.alarm") }
export function initReminderService(app) {
  if (!app._sbReminders) app._sbReminders = createReminderService({storage, loadAlarm, now: () => Date.now()})
  boundApp = app
}
export function bindReminderService(vm) {
  const app = vm && vm.$app && vm.$app.$def
  if (app) boundApp = app
}
function service() {
  const app = boundApp || (typeof global !== "undefined" && global.__sbAppDef)
  return app && app._sbReminders
}
export const reminderService = {
  probe() { const s = service(); return s ? s.probe() : {available: false, reason: "提醒服务未初始化，仅可保存事项"} },
  read(cb) { const s = service(); return s ? s.read(cb) : cb(false, []) },
  subscribe(fn) { const s = service(); return s ? s.subscribe(fn) : null },
  submit(owner, title, config, cb, canPresent) { const s = service(); return s ? s.submit(owner, title, config, cb, canPresent) : cb({ok: false, reason: "提醒服务未初始化"}) },
  confirmRemoved(id, cb) { const s = service(); return s ? s.confirmRemoved(id, cb) : cb(false) },
  stopWaiting() { const s = service(); return !!(s && s.stopWaiting()) },
  canStopWaiting() { const s = service(); return !!(s && s.canStopWaiting()) },
  isBusy() { const s = service(); return !!(s && s.isBusy()) }
}
