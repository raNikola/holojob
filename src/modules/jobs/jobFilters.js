import { statusFilterLabel } from '../applications/appliedFilter.js'
import { sourceLabel } from '../sources/sourceLabel.js'
import { isBlockedByVisa } from './workAuthorization.js'
import { describeRange, matchesSalary, salaryRangeOf } from './salaryFilter.js'
import geography from '../../data/geography.json' with { type: 'json' }

export function getJobProvider(job) {
  return job.provider || job.site || ''
}

/** What the Provider filter compares: a job added by hand is "manual" (the flag, not its Source URL), any other its connector. */
const providerOf = (job) => (job?.manualEntry === true ? 'manual' : getJobProvider(job))
export const MANUAL_PROVIDER = 'Manual'

const foldName = (text) => String(text ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/^[ .]+|[ .]+$/g, '')
const COUNTRY_NAMES = new Set(geography.countries.flatMap((c) => [c.name, ...(c.aliases || [])]).map(foldName))
const COUNTRY_JOINERS = new Set(['of', 'in', 'for', 'de', 'du'])

/**
 * The company without a trailing country, as the dedupe key does it (python/job_discovery/dedupe_jobs.py `_company_name`):
 * "Fivetran Serbia" is Fivetran's Serbian entity. A name that ends "of <country>" ("Bank of Serbia") is the country's own and stays whole.
 * `name` keeps the writing of the first words; `key` is lower-case with single spaces.
 */
export function companyParts(value) {
  const words = String(value ?? '').trim().split(/\s+/).filter(Boolean)
  const lower = words.map((w) => w.toLowerCase())
  for (const size of [2, 1]) {
    if (lower.length > size && COUNTRY_NAMES.has(foldName(lower.slice(-size).join(' ')))) {
      const rest = lower.slice(0, -size)
      if (!COUNTRY_JOINERS.has(rest[rest.length - 1])) return { name: words.slice(0, -size).join(' '), key: rest.join(' ') }
    }
  }
  return { name: words.join(' '), key: lower.join(' ') }
}

/** The Company filter's entries, one per company, `{ value, label }` with the number of jobs in `jobs`, sorted by name. */
export function getCompanyOptions(jobs) {
  const entries = new Map()
  for (const job of jobs || []) {
    const { name, key } = companyParts(job.company)
    if (!key) continue
    const entry = entries.get(key) || { value: name, count: 0 }
    entry.count += 1
    entries.set(key, entry)
  }
  return [...entries.values()]
    .sort((a, b) => a.value.localeCompare(b.value, undefined, { sensitivity: 'base' }))
    .map(({ value, count }) => ({ value, label: `${value} (${count})` }))
}

/** A multi-value filter as a list. A string saved by an older single-select reads as a list of one. */
export function normalizeMultiFilter(value) {
  if (Array.isArray(value)) return value.filter(Boolean)
  return value ? [value] : []
}

/** Search and Location take up to this many terms each (owner decision 2026-12-10). */
export const MAX_TERMS = 3

/**
 * The terms of a Search or Location filter: a list of at most MAX_TERMS trimmed, non-empty, distinct (case aside) strings. A single string saved before the
 * tags existed reads as a list of one.
 */
export function normalizeTerms(value) {
  const list = Array.isArray(value) ? value : (value == null ? [] : [value])
  const seen = new Set()
  const out = []
  for (const item of list) {
    const term = String(item ?? '').trim()
    if (!term || seen.has(term.toLowerCase())) continue
    seen.add(term.toLowerCase())
    out.push(term)
    if (out.length === MAX_TERMS) break
  }
  return out
}

/**
 * A job that was seen in an earlier search and has since disappeared from its source (`isClosed`, set by
 * python/job_scoring/job_history.py). That is not proof the position is closed. Nothing else counts, so a
 * job with no such field stays; the match score, location and work-authorization status play no part.
 */
export function isNoLongerListed(job) {
  return job?.isClosed === true
}

/**
 * An ad the company's board does not list in the latest complete check: the route's class `closed`, or `absent` WITH the mark of a complete check (`absentSince`),
 * or on a stored row `isAbsent` / `isClosed` (python/job_scoring/job_history.py). Owner decision 2026-11-18: the default list and its order leave these out; the filter
 * `showNotOnBoard` brings them back (All holds them either way). An ad the owner has worked on (saved, applied, or with an application) stays.
 *
 * An `absent` ad with no `absentSince` is one a SEARCH (JobSpy, Infostud) ran and did not return: a search proves nothing about the ad, so it is not "not on the
 * board" and is not left out here. It stays in Active within the Settings period (owner decision 2026-11-24; `allAds.js`), "Not in latest search", never closed.
 */
export function isNotOnBoard(job) {
  const gone = job?.class ? job.class === 'closed' || (job.class === 'absent' && Boolean(job.absentSince)) : job?.isClosed === true || job?.isAbsent === true
  if (!gone) return false
  const worked = job?.status === 'saved' || job?.status === 'applied_manually' || Boolean(job?.applicationTracking) || job?.protectedAd === true || job?.keptByUser === true
  return !worked
}

/** Whether the filters hide this ad as not on the board. */
export const hiddenAsNotOnBoard = (job, filters = {}) => !filters?.showNotOnBoard && isNotOnBoard(job)

/**
 * A stored row absent from current results: the last imported file lacks it, and it was kept only because it holds the
 * owner's data (`importJobsFromFile`). Temporary protection until the Step 5 job-state overlay (docs/DECISIONS.md). Not an
 * orphan, which is Step 5's record with no matching active discovery record, and says nothing about the ad being closed.
 */
export function isOffList(job) {
  return job?.offList === true
}

/** The jobs current results hold: what counts, totals and lists use by default. */
export const onListJobs = (jobs) => (jobs || []).filter((job) => !isOffList(job))

/** The jobs the Jobs screen lists under `filters`, before the other filters apply. */
export const listedJobs = (jobs, filters = {}) => (filters?.showOffList ? (jobs || []) : (jobs || []).filter((job) => !isOffList(job) || job.keptByUser === true))

const lowerSet = (values) => new Set(values.map((v) => String(v).toLowerCase()))

/**
 * `appliedJobIds` is the set of jobs with a non-voided application (appliedFilter.js); the status
 * value "applied" reads it, since the tracker store, not the job record, says whether a job was applied to.
 */
export function filterJobs(jobs, filters = {}, { appliedJobIds = null } = {}) {
  const {
    searchText = [],
    location = [],
    site = [],
    provider = [],
    company = [],
    remoteOnly = false,
    hideNeedsVisa = false,
    hideNoLongerListed = false,
    showNotOnBoard = false,
    showOffList = false,
    status = '',
    salaryIncludeUnknown = true,
  } = filters

  const salaryRange = salaryRangeOf(filters)
  const sites = lowerSet(normalizeMultiFilter(site))
  const providers = lowerSet(normalizeMultiFilter(provider))
  const companies = new Set(normalizeMultiFilter(company).map((c) => companyParts(c).key))
  const searchTerms = normalizeTerms(searchText).map((t) => t.toLowerCase())
  const locationTerms = normalizeTerms(location).map((t) => t.toLowerCase())

  return (jobs || []).filter((job) => {
    if (!showOffList && isOffList(job) && job.keptByUser !== true) return false // an ad the owner kept stays listed; the numbers still leave it out
    if (status === 'applied') {
      if (!appliedJobIds?.has(job.jobId)) return false
    } else if (status && job.status !== status) return false
    if (!matchesSalary(job.salaryMonthlyEur, salaryRange, salaryIncludeUnknown !== false)) return false
    if (remoteOnly && !job.isRemote) return false
    if (hideNoLongerListed && isNoLongerListed(job)) return false
    if (!showNotOnBoard && isNotOnBoard(job)) return false
    if (hideNeedsVisa && isBlockedByVisa(job)) return false
    if (sites.size && !sites.has((job.site || '').toLowerCase())) return false
    if (providers.size && !providers.has(providerOf(job).toLowerCase())) return false
    if (companies.size && !companies.has(companyParts(job.company).key)) return false
    // A field matches when the ad contains ANY of its terms; the fields still combine with AND.
    if (locationTerms.length) {
      const place = (job.location || '').toLowerCase()
      if (!locationTerms.some((t) => place.includes(t))) return false
    }

    if (searchTerms.length) {
      const haystack = [
        job.title,
        job.company,
        job.location,
        job.site,
        job.provider,
        job.source,
        job.description,
        job.searchTerm,
        job.reason,
        job.historyReason,
      ].join(' ').toLowerCase()
      if (!searchTerms.some((t) => haystack.includes(t))) return false
    }

    return true
  })
}

export function getUniqueSites(jobs) {
  return [...new Set((jobs || []).map((j) => j.site).filter(Boolean))].sort()
}

/** The connectors present in `jobs`, sorted; "Manual" (jobs added by hand) is listed first when there are any. */
export function getUniqueProviders(jobs) {
  const all = new Set((jobs || []).map((j) => providerOf(j)).filter(Boolean))
  const hasManual = all.delete('manual')
  return [...(hasManual ? [MANUAL_PROVIDER] : []), ...[...all].sort()]
}

export function getUniqueLocations(jobs) {
  return [...new Set((jobs || []).map((j) => j.location).filter(Boolean))].sort()
}

/**
 * The active filters as chips: `{ key, label, patch }`, where `patch` resets that filter. Pure.
 * A salary field that is `null` means "use the profile's figure" and `withProfileSalaryDefaults`
 * has already replaced it, so what reaches here is the effective value; clearing sets '' (an
 * explicit empty), never null, or the profile figure would come straight back.
 */
export function activeFilterChips(filters = {}) {
  const chips = []
  const add = (key, label, patch) => chips.push({ key, label, patch })
  const searches = normalizeTerms(filters.searchText)
  if (searches.length) add('searchText', `Search: ${searches.join(' or ')}`, { searchText: [] })
  const places = normalizeTerms(filters.location)
  if (places.length) add('location', `Location: ${places.join(' or ')}`, { location: [] })
  const sites = normalizeMultiFilter(filters.site)
  if (sites.length) add('site', `Source: ${sites.join(', ')}`, { site: [] })
  if (filters.status) add('status', `Status: ${statusFilterLabel(filters.status)}`, { status: '' })
  if (filters.remoteOnly) add('remoteOnly', 'Remote only', { remoteOnly: false })
  const providers = normalizeMultiFilter(filters.provider)
  if (providers.length) add('provider', `Provider: ${providers.map(sourceLabel).join(', ')}`, { provider: [] })
  const companies = normalizeMultiFilter(filters.company)
  if (companies.length) add('company', `Company: ${companies.join(', ')}`, { company: [] })
  const { from, to } = salaryRangeOf(filters)
  if (from != null || to != null) {
    const hidesUnknown = filters.salaryIncludeUnknown === false ? ', jobs without salary hidden' : ''
    add('salary', `Salary: ${describeRange(from, to)}${hidesUnknown}`, SALARY_CLEARED)
  }
  if (filters.hideNoLongerListed) add('hideNoLongerListed', 'Hiding jobs no longer listed', { hideNoLongerListed: false })
  if (filters.showNotOnBoard) add('showNotOnBoard', "Showing ads not on the company's board", { showNotOnBoard: false })
  if (filters.hideNeedsVisa) add('hideNeedsVisa', 'Hiding jobs that need a visa', { hideNeedsVisa: false })
  return chips
}

/**
 * Clears the salary range. Explicit '' (not null) so the profile's figures do not refill it, and the
 * three fields of the old panel are reset so nothing stale is left behind. The "include jobs without
 * salary" checkbox is not touched.
 */
export const SALARY_CLEARED = { salaryMode: 'cleared', salaryFrom: '', salaryTo: '', minSalary: null, desiredSalaryMin: null, desiredSalaryMax: null }

/**
 * Gives the salary back to the profile: untouched again, so the profile's current figures apply (they are
 * read at render, not copied), and the checkbox is ON.
 */
export const SALARY_RESET = {
  salaryMode: 'untouched', salaryFrom: null, salaryTo: null, minSalary: null, desiredSalaryMin: null, desiredSalaryMax: null, salaryIncludeUnknown: true,
}

/** The patch that clears every filter. Salary fields become '' (not null) so the profile's figures do not refill them. */
export const CLEAR_ALL_FILTERS = {
  searchText: [],
  location: [],
  site: [],
  provider: [],
  company: [],
  remoteOnly: false,
  hideNeedsVisa: false,
  hideNoLongerListed: false,
  showNotOnBoard: false,
  status: '',
  ...SALARY_CLEARED,
  salaryIncludeUnknown: true,
}

/** Filters inside "More filters" that are active, so the toggle can show a count. */
export const MORE_FILTER_KEYS = ['provider', 'company', 'salary', 'hideNeedsVisa', 'hideNoLongerListed', 'showNotOnBoard']
export function moreFiltersCount(chips) {
  return chips.filter((c) => MORE_FILTER_KEYS.includes(c.key)).length
}
