import storage from "@system.storage"
import {setJson} from "./storage"

export const agendaKey = (kind) => kind === "todo" ? "todos" : "agenda_items"
export function loadAgenda(kind, cb) {
  try {
    storage.get({key: "sb_v1_" + agendaKey(kind), default: "[]", success(raw) {
      let list
      try {
        list = JSON.parse(raw || "[]")
        if (!Array.isArray(list) || list.some((x) => !x || typeof x.id !== "string" || typeof x.text !== "string")) return cb(false, [])
      } catch (e) { return cb(false, []) }
      cb(true, list)
    }, fail() { cb(false, []) }})
  } catch (e) { cb(false, []) }
}
export function saveAgenda(kind, list, cb) {
  setJson(agendaKey(kind), list, cb)
}
