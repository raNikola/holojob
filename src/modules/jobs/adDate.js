// The date an ad shows in the Jobs list's "Date" column and on Job Details (owner brief 2026-12-14). Pure; display and sort only: no score, filter or default order reads it
// (the default order keeps `postedTimeOf`). The three dates are never merged: the source's date (`datePosted`), the day Holojob first saw the ad (`firstSeen`), and the
// ad's own deadline (jobDeadline.js).
//
// Reliability (the rule of Stapply's age cap, stapply_provider.py): a `datePosted` is usable when it parses and is not in the future. Parses = ISO, RFC 2822, or an epoch in
// seconds or milliseconds (Lever and RemoteOK write those). A source whose date is a last-modified date says so: Greenhouse's provider writes `updated_at` first, so its date
// is "Updated". Ashby writes `publishedAt` else `updatedAt` into the same field and nothing stored tells which, so Ashby reads "Posted" (see Known Limitations).
// The date LinkedIn gives can be renewed by a repost (docs/ROADMAP.md, Known Limitations); the column does not change for it.

const DAY = 24 * 60 * 60 * 1000
const EPOCH = /^\d{10}(\d{3})?(\.\d+)?$/

/** Providers whose `datePosted` is the last change of the posting, not its posting date. */
const UPDATED_PROVIDERS = new Set(['greenhouse'])

/** The time a stored date names, or null when it does not parse. */
export function parseAdDate(value) {
  if (value === null || value === undefined || value === '') return null
  const text = String(value).trim()
  if (!text) return null
  if (EPOCH.test(text)) {
    const number = Number(text)
    return number > 1e11 ? number : number * 1000
  }
  const time = Date.parse(text)
  return Number.isFinite(time) ? time : null
}

const isoDay = (time) => new Date(time).toISOString().slice(0, 10)
const localMidnight = (value) => {
  const date = new Date(value)
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
}

/** "today", "3d ago", "5mo ago", "2y ago": whole local days (under 30 days, days; under a year, months of 30 days; then years). Never negative. */
export function relativeAge(time, today) {
  const days = Math.max(0, Math.round((localMidnight(today) - localMidnight(time)) / DAY))
  if (days < 1) return 'today'
  if (days < 30) return `${days}d ago`
  if (days < 365) return `${Math.floor(days / 30)}mo ago`
  return `${Math.floor(days / 365)}y ago`
}

/**
 * What the Date column shows for an ad, or null with no usable date at all.
 * @param {object} row
 * @param {number} today  midnight of the viewer's day (`dayOf`); a date later than tomorrow is "in the future" and is not used
 * @returns {{ kind: 'posted'|'updated'|'found', time: number, day: string, text: string, title: string } | null}
 */
export function adDateOf(row, today) {
  return sourceDateOf(row, today) ?? foundDateOf(row, today)
}

/** The source's own date alone, or null when it is missing, unreadable or in the future. `kind` says what the source gives: its posting date or its last change. */
export function sourceDateOf(row, today) {
  const posted = parseAdDate(row?.datePosted)
  if (posted === null || posted > today + 2 * DAY) return null
  const updated = UPDATED_PROVIDERS.has(String(row?.provider ?? '').toLowerCase())
  const day = isoDay(posted)
  return updated
    ? { kind: 'updated', time: posted, day, text: `${relativeAge(posted, today)} · Updated`, title: `Updated ${day} (this source gives the last change, not the posting date)` }
    : { kind: 'posted', time: posted, day, text: relativeAge(posted, today), title: `Posted ${day} by the source` }
}

/** The day Holojob first saw the ad (`firstSeen`) alone, or null. */
export function foundDateOf(row, today) {
  const found = parseAdDate(row?.firstSeen)
  if (found === null) return null
  const day = isoDay(found)
  return { kind: 'found', time: found, day, text: `${relativeAge(found, today)} · Found`, title: `First seen by Holojob ${day} (the source gives no posting date)` }
}

/** The sort value: the displayed moment (newest = largest); null with no date, which sorts last. */
export const adDateSortValue = (row, today) => adDateOf(row, today)?.time ?? null

/** Where an "Apply by" date comes from, for Job Details: the board's own date or one read from the ad's text. */
export const applyBySourceWords = (row) => (row?.applyDeadlineSource === 'ad_text' ? 'read from the ad text' : 'the board\'s own date')
