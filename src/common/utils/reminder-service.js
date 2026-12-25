import storage from "@system.storage"
import {createReminderService} from "../engines/reminder-service-core"

// Import inside the guarded path: old firmware may throw while resolving an absent feature.
function loadAlarm() {
  return require("@system.alarm")
}
export const reminderService = createReminderService({storage, loadAlarm, now: () => Date.now()})
