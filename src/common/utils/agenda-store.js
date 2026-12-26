import storage from "@system.storage"
import {createAgendaCoordinator} from "../engines/agenda-store-core"
let boundApp = null
export const agendaKey = (kind) => kind === "todo" ? "todos" : "agenda_items"
export function initAgendaStore(app) {
  if (!app._sbAgenda) app._sbAgenda = createAgendaCoordinator(storage)
  boundApp = app
}
export function bindAgendaStore(vm) {
  const app = vm && vm.$app && vm.$app.$def
  if (app) boundApp = app
}
function coordinator() {
  const app = boundApp || (typeof global !== "undefined" && global.__sbAppDef)
  return app && app._sbAgenda
}
export function loadAgenda(kind, cb) {
  const store = coordinator()
  if (!store) return cb(false, [], {reason: "共享事项存储未初始化"})
  store.read(agendaKey(kind), cb)
}
export function mutateAgenda(kind, reducer, cb) {
  const store = coordinator()
  if (!store) return cb(false, [], {reason: "共享事项存储未初始化"})
  store.mutate(agendaKey(kind), reducer, cb)
}
export function replaceAgenda(kind, list, cb) {
  mutateAgenda(kind, () => ({list}), cb)
}
