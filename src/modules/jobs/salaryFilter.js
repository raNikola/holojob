/**
 * The Jobs salary filter: one range in EUR per month (From, To), parsed and checked here, matched
 * against `job.salaryMonthlyEur` ({ min, max } from python/job_scoring/salary.py, already in EUR per
 * month). No currency conversion happens in the browser. Pure.
 */

export const SALARY_PRESETS = [2000, 3000, 4000]
const MAX_DIGITS = 9

/** Keeps digits only: no decimals, letters or minus. Returns '' when nothing is left. */
export function sanitizeAmount(text) {
  return String(text ?? '').replace(/\D/g, '').slice(0, MAX_DIGITS)
}

/** A non-negative integer from typed text or a stored value, or null for empty / unreadable. */
export function parseAmount(value) {
  if (value === '' || value == null) return null
  if (typeof value === 'number') return Number.isFinite(value) && value >= 0 ? Math.floor(value) : null
  const digits = sanitizeAmount(value)
  return digits === '' ? null : Number(digits)
}

/** Digits grouped by dots: "1000000" -> "1.000.000". */
export const groupDigits = (digits) => String(digits).replace(/\B(?=(\d{3})+$)/g, '.')

/** 3000 -> "3.000"; null -> "". The dot is the thousands separator everywhere a salary figure is typed or shown in the Jobs filters. */
export function formatAmount(n) {
  return n == null ? '' : groupDigits(n)
}

/**
 * The text of a salary field after an edit, and where the caret goes: the field shows the digits with dot separators; the caret stays after the same number of digits it
 * followed before (a separator never holds the caret). Digits only (no decimals, letters or minus), at most MAX_DIGITS, leading zeros dropped, empty stays empty.
 * @param {string} raw    the field's text as the browser has it after the edit
 * @param {number} caret  the browser's caret in `raw`
 */
export function editAmount(raw, caret = String(raw ?? '').length) {
  const text = String(raw ?? '')
  const before = text.slice(0, caret).replace(/\D/g, '').replace(/^0+(?=\d)/, '')
  const digits = sanitizeAmount(text).replace(/^0+(?=\d)/, '')
  const shown = groupDigits(digits)
  let seen = 0
  let at = 0
  const want = Math.min(before.length, digits.length)
  while (seen < want && at < shown.length) { if (shown[at] !== '.') seen += 1; at += 1 }
  return { text: shown, caret: at }
}

/**
 * The digits of a pasted text. A last part of one or two digits after a "." or "," is a decimal and is dropped ("1234.56" is 1234, never 123456); three digits after it are
 * a thousands group ("1.000" is 1000, "1,234,567" is 1234567).
 */
export function pastedAmount(text) {
  const clean = String(text ?? '').trim().replace(/[^\d.,]/g, '')
  const whole = clean.replace(/[.,]\d{1,2}$/, '')
  return whole.replace(/\D/g, '')
}

/** True when From is above To. Either side empty is never an error. */
export function rangeError(from, to) {
  return from != null && to != null && from > to
}

export const RANGE_ERROR_TEXT = 'From must not be above To. The previous range stays active until this is fixed.'

/** One line under the control: "At least 3,000 / month", "Up to 4,000 / month", "2,000 to 4,000 / month", or '' for no range. */
export function describeRange(from, to) {
  if (from == null && to == null) return ''
  if (to == null) return `At least ${formatAmount(from)} / month`
  if (from == null) return `Up to ${formatAmount(to)} / month`
  return `${formatAmount(from)} to ${formatAmount(to)} / month`
}

/**
 * Does a job's pay match the range? A range of pay overlaps the filter range; a single figure
 * (min === max) is the same test, so it matches when it lies inside. No range matches everything.
 * A job with no readable pay follows `includeUnknown`.
 */
export function matchesSalary(pay, { from = null, to = null } = {}, includeUnknown = true) {
  if (from == null && to == null) return true
  if (!pay) return includeUnknown
  if (from != null && pay.max < from) return false
  if (to != null && pay.min > to) return false
  return true
}

/**
 * The three states of the salary filter, stored in `filters.salaryMode` (the only place they are named):
 * - 'untouched': never edited; the profile's figures apply when it has them (jobSalary.js);
 * - 'set': the owner typed a range (`salaryFrom` / `salaryTo`, '' = open end);
 * - 'cleared': the owner emptied it (x, Clear all, or deleting the numbers); stays empty, never refilled
 *   from the profile, also after a reload.
 */
export const SALARY_MODES = ['untouched', 'set', 'cleared']

/**
 * The mode of a saved filters object. A stored `salaryMode` wins. Older state has none: the current-shape
 * keys `salaryFrom` / `salaryTo` were written only by the owner's edits, so a figure means 'set' and a pair
 * of empties 'cleared'. The three-field panel's keys (minSalary, ...) with a figure mean 'set'; with only
 * empty strings or nulls they are NOT read as cleared (an emptied old field cannot be told from one that
 * was never typed in), so the state is 'untouched'.
 */
export function salaryModeOf(filters = {}) {
  if (SALARY_MODES.includes(filters.salaryMode)) return filters.salaryMode
  if (filters.salaryFrom != null || filters.salaryTo != null) {
    return parseAmount(filters.salaryFrom) != null || parseAmount(filters.salaryTo) != null ? 'set' : 'cleared'
  }
  const legacy = [filters.minSalary, filters.desiredSalaryMin, filters.desiredSalaryMax]
  return legacy.some((v) => parseAmount(v) != null) ? 'set' : 'untouched'
}

/**
 * The range a filters object stands for. Two shapes:
 * - current: `salaryFrom` / `salaryTo`;
 * - saved by the three-field panel: `minSalary` and `desiredSalaryMin` both mean "top figure reaches
 *   it", so together they are one From, the larger of the two (the same jobs pass as before), and
 *   `desiredSalaryMax` is To. Nothing is lost, only merged.
 */
export function salaryRangeOf(filters = {}) {
  if (filters.salaryMode === 'cleared') return { from: null, to: null }
  if (filters.salaryFrom != null || filters.salaryTo != null) {
    return { from: parseAmount(filters.salaryFrom), to: parseAmount(filters.salaryTo) }
  }
  const lows = [parseAmount(filters.minSalary), parseAmount(filters.desiredSalaryMin)].filter((n) => n != null)
  return { from: lows.length ? Math.max(...lows) : null, to: parseAmount(filters.desiredSalaryMax) }
}

/** The profile's salary as a range: From the larger of minimum and desired-from, To the desired maximum. null = not in the profile. */
export function profileSalaryDefaults(basicProfile) {
  const lows = [basicProfile?.minSalaryEur, basicProfile?.desiredSalaryMinEur].map(parseAmount).filter((n) => n != null)
  return { from: lows.length ? Math.max(...lows) : null, to: parseAmount(basicProfile?.desiredSalaryMaxEur) }
}

/**
 * What the Salary control tells the owner about where its values come from, or null when the profile has
 * no salary (nothing to compare with, no reset):
 * 'profile' (untouched, or a range equal to the profile's), 'differs' (set to something else),
 * 'cleared' (emptied).
 */
export function salaryMarker(filters, basicProfile) {
  const d = profileSalaryDefaults(basicProfile)
  if (d.from == null && d.to == null) return null
  const mode = salaryModeOf(filters)
  if (mode === 'untouched') return 'profile'
  if (mode === 'cleared') return 'cleared'
  const { from, to } = salaryRangeOf(filters)
  return from === d.from && to === d.to ? 'profile' : 'differs'
}

/** "min 1,500, desired 2,000–2,500 EUR/month", or '' when the profile has no salary. */
export function profileSalaryFigures(basicProfile) {
  const min = parseAmount(basicProfile?.minSalaryEur)
  const lo = parseAmount(basicProfile?.desiredSalaryMinEur)
  const hi = parseAmount(basicProfile?.desiredSalaryMaxEur)
  const parts = []
  if (min != null) parts.push(`min ${formatAmount(min)}`)
  if (lo != null && hi != null) parts.push(`desired ${formatAmount(lo)}–${formatAmount(hi)}`)
  else if (lo != null) parts.push(`desired from ${formatAmount(lo)}`)
  else if (hi != null) parts.push(`desired up to ${formatAmount(hi)}`)
  return parts.length ? `${parts.join(', ')} EUR/month` : ''
}

/** Tooltip of the Salary "!" marker for a `salaryMarker` value; '' when there is nothing to say. */
export function salaryMarkerText(marker, basicProfile) {
  const figures = profileSalaryFigures(basicProfile)
  if (!figures) return ''
  if (marker === 'profile') return `Taken from your profile (${figures}). Change it in Profile.`
  if (marker === 'differs') return `Differs from your profile (${figures}).`
  if (marker === 'cleared') return `Cleared. Your profile has ${figures}.`
  return ''
}
