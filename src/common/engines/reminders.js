// Vela alarm has hour/minute/weekdays only; never emulate a dated alarm with JS timers.
export const REPEAT_OPTIONS = [
  {id: "once", label: "一次"}, {id: "daily", label: "每天"},
  {id: "weekdays", label: "工作日"}, {id: "weekly", label: "每周"}
]
export const WEEK_OPTIONS = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"]
export const LEAD_OPTIONS = [0, 5, 10, 15, 30, 60]
const pad = (n) => n < 10 ? "0" + n : String(n)
export const localDate = (d) => d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate())
export const clockText = (h, m) => pad(h) + ":" + pad(m)
export function parseLocalDate(s) {
  const a = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ""))
  if (!a) return null
  const y = Number(a[1]), m = Number(a[2]), day = Number(a[3])
  const d = new Date(y, m - 1, day)
  return y >= 2000 && y <= 2099 && d.getFullYear() === y && d.getMonth() === m - 1 && d.getDate() === day ? d : null
}
export function defaultReminder(now) {
  const d = new Date(now + 10 * 60000)
  return {date: localDate(d), hour: d.getHours(), minute: d.getMinutes(), repeat: "once", weekday: (d.getDay() + 6) % 7, lead: 0}
}
export function validateReminder(r) {
  if (!r || !parseLocalDate(r.date)) return "日期须为 2000-2099 年内的有效日期"
  if (!Number.isInteger(r.hour) || r.hour < 0 || r.hour > 23 || !Number.isInteger(r.minute) || r.minute < 0 || r.minute > 59) return "时间须为 00:00-23:59"
  if (!REPEAT_OPTIONS.some((x) => x.id === r.repeat)) return "重复类型无效"
  if (!Number.isInteger(r.weekday) || r.weekday < 0 || r.weekday > 6) return "星期无效"
  if (LEAD_OPTIONS.indexOf(r.lead) < 0) return "提前时间无效"
  return ""
}
export function reminderSummary(r) {
  if (!r) return "未设置提醒时间"
  if (validateReminder(r)) return "提醒设置无效，请编辑"
  const rep = REPEAT_OPTIONS.filter((x) => x.id === r.repeat)[0].label
  return (r.repeat === "once" ? r.date : rep + (r.repeat === "weekly" ? " " + WEEK_OPTIONS[r.weekday] : "")) + " " + clockText(r.hour, r.minute) + (r.lead ? " · 提前" + r.lead + "分钟" : "")
}
export function alarmMessage(r, title) {
  const name = r && typeof r.shortName === "string" && r.shortName.trim()
  return Array.from(name || String(title || "事项提醒")).slice(0, 10).join("")
}
export function planAlarm(r, title, now) {
  const error = validateReminder(r)
  if (error) return {ok: false, reason: error}
  const eventMinute = r.hour * 60 + r.minute
  const shifted = eventMinute - r.lead
  const shiftDay = shifted < 0 ? -1 : 0
  const alarmMinute = (shifted + 1440) % 1440
  const payload = {hour: Math.floor(alarmMinute / 60), minute: alarmMinute % 60, message: alarmMessage(r, title), vibrate: true}
  let at = 0
  if (r.repeat === "once") {
    const d = parseLocalDate(r.date)
    d.setHours(r.hour, r.minute, 0, 0)
    // Date silently normalizes missing wall times during a spring-forward gap.
    if (localDate(d) !== r.date || d.getHours() !== r.hour || d.getMinutes() !== r.minute) return {ok: false, reason: "该本地时间不存在，请避开时区切换时段"}
    at = d.getTime() - r.lead * 60000
    const target = new Date(at)
    if (target.getHours() !== payload.hour || target.getMinutes() !== payload.minute) return {ok: false, reason: "提前量跨越时区切换，请调整时间"}
    if (at <= now) return {ok: false, reason: "提醒时间已过，请调整日期、时刻或提前量"}
    const next = new Date(now)
    next.setHours(payload.hour, payload.minute, 0, 0)
    if (next.getTime() <= now) next.setDate(next.getDate() + 1)
    if (next.getTime() !== at) return {ok: false, reason: "系统闹钟不支持指定日期：仅能提交下一次到达该时刻的提醒；事项可先保存，届时再提交"}
    // Omitting days is the documented one-shot form.
  } else {
    const eventDays = r.repeat === "daily" ? [0, 1, 2, 3, 4, 5, 6] : r.repeat === "weekdays" ? [0, 1, 2, 3, 4] : [r.weekday]
    payload.days = eventDays.map((x) => (x + shiftDay + 7) % 7).sort((a, b) => a - b)
  }
  return {ok: true, payload, at, offset: new Date(now).getTimezoneOffset(), summary: reminderSummary(r), alarmTime: clockText(payload.hour, payload.minute)}
}
export const activeAlarm = (r) => r && (r.state === "pending" || r.state === "accepted")
export const alarmStateText = (r) => r.timeUnverified ? "系统确认时间待核对 · 请检查闹钟" : r.state === "accepted" ? "系统已接受 · 请核对闹钟" : r.state === "pending" ? "结果不明 · 请核对系统闹钟" : r.state === "cleared" ? "已由你核对系统并确认清理" : "未创建"
