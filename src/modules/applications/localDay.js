/**
 * The calendar day nudges, "overdue" and the board's day counts are read in: the day on the clock of the machine the browser runs on
 * (the owner's zone), never the UTC day, which is the previous or next day for an hour or two around midnight in Serbia.
 * The server counts event dates the same way (`localDay` in scripts/application-store.js).
 */
export function todayLocal(now = new Date()) {
  const pad = (n) => String(n).padStart(2, '0')
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

/** The local wall-clock now as `YYYY-MM-DDTHH:mm`, the format of `<input type="datetime-local">` and of an interview time. Never the UTC clock. */
export function nowLocal(now = new Date()) {
  const pad = (n) => String(n).padStart(2, '0')
  return `${todayLocal(now)}T${pad(now.getHours())}:${pad(now.getMinutes())}`
}

/** An interview time: local wall-clock `YYYY-MM-DDTHH:mm` naming a real day and minute. A past time is fine. */
export function isInterviewAt(value) {
  const m = typeof value === 'string' ? /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value) : null
  if (!m) return false
  const [year, month, day, hour, minute] = m.slice(1).map(Number)
  const d = new Date(Date.UTC(year, month - 1, day, hour, minute))
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day && hour < 24 && minute < 60
}
