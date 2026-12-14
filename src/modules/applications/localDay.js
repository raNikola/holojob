/**
 * The calendar day nudges, "overdue" and the board's day counts are read in: the day on the clock of the machine the browser runs on
 * (the owner's zone), never the UTC day, which is the previous or next day for an hour or two around midnight in Serbia.
 * The server counts event dates the same way (`localDay` in scripts/application-store.js).
 */
export function todayLocal(now = new Date()) {
  const pad = (n) => String(n).padStart(2, '0')
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}
