// A job the owner types in by hand. Pure helpers: validation, URL normalising, the record to store.
// Nothing here talks to the server, and Notes / extra links / Source URL are owner-only (they stay in the browser's job record).

/**
 * The only fields of a manual job that go to the server's scoring (python/job_scoring/manual_jobs.py SCORING_FIELDS, kept
 * in step by a test). Notes, extra links and the Source URL are not among them. `sourceChoice` is the old Source select, kept
 * readable on jobs that have it.
 */
export const SCORING_FIELDS = [
  'jobId', 'title', 'company', 'description', 'jobUrl', 'location', 'salary', 'site', 'provider',
  'sourceChoice', 'status', 'createdAt', 'firstSeen', 'lastSeen', 'scrapedAt', 'updatedAt',
]

/** The scoring payload of a stored manual job: the string fields above, nothing else. */
export function scoringPayload(job) {
  return Object.fromEntries(SCORING_FIELDS.filter((field) => typeof job?.[field] === 'string').map((field) => [field, job[field]]))
}

/** Fields a re-import of the scored-jobs file must carry over from the stored record. */
export const MANUAL_FIELDS = ['manualEntry', 'sourceChoice', 'sourceUrl', 'notes', 'extraLinks', 'createdAt']

/** Carried over from the stored record only for a hand-entered job: an edit made here is newer than the scored file's copy. */
export const MANUAL_ONLY_FIELDS = ['jobUrl', 'site', 'updatedAt']

/** The stored value of a job the owner applied to. It is never renamed: storage, filters, the ledger and the server all use it. Only the label differs. */
export const APPLIED_STATUS = 'applied_manually'
export const APPLIED_LABEL = 'Applied'

/** `applied_manually` is shown as "Applied"; any other status keeps its stored wording. The default `new` has no label at all (owner brief 2026-12-14): '' */
export function jobStatusLabel(status) {
  if (!status || status === 'new') return ''
  if (status === APPLIED_STATUS) return APPLIED_LABEL
  return String(status).replace(/_/g, ' ')
}

/**
 * The URL as compared for duplicates: http(s) only, lowercase host, no query, hash or trailing slash.
 * @returns {string|null} null when the text is not an http(s) URL
 */
export function normalizeJobUrl(raw) {
  const text = String(raw ?? '').trim()
  if (!text) return null
  let url
  try {
    url = new URL(text)
  } catch {
    return null
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
  const path = url.pathname.replace(/\/+$/, '')
  return `${url.protocol}//${url.host.toLowerCase()}${path}`
}

const TRACKING_PARAMS = new Set(['ref', 'refid', 'trackingid', 'source', 'gclid', 'fbclid'])

/**
 * `normalizeJobUrl` that keeps the query parameters which identify a posting (?gh_jid=, ?currentJobId=, ?jk=).
 * Used by the add-time duplicate check and by anything that drops a row
 * silently, so a board that tells postings apart by query string does not collapse to one job.
 * Tracking parameters (utm_*, ref, refId, trackingId, source, gclid, fbclid) are removed, the rest sorted.
 */
export function identityJobUrl(raw) {
  const base = normalizeJobUrl(raw)
  if (!base) return null
  const pairs = [...new URL(String(raw).trim()).searchParams.entries()]
    .filter(([key]) => !key.toLowerCase().startsWith('utm_') && !TRACKING_PARAMS.has(key.toLowerCase()))
    .sort(([ak, av], [bk, bv]) => (ak < bk ? -1 : ak > bk ? 1 : av < bv ? -1 : av > bv ? 1 : 0))
  return pairs.length ? `${base}?${new URLSearchParams(pairs).toString()}` : base
}

/** The stored job whose main link matches `url`, or null. */
export function findDuplicateByUrl(jobs, url) {
  const key = identityJobUrl(url)
  if (!key) return null
  return (jobs || []).find((job) => identityJobUrl(job.jobUrl) === key) ?? null
}

/** The extra link rows that carry something; a row with only a label is an error, an empty row is dropped. */
export function cleanExtraLinks(rows) {
  return (rows || [])
    .map((row) => ({ url: String(row?.url ?? '').trim(), label: String(row?.label ?? '').trim() }))
    .filter((row) => row.url || row.label)
}

/**
 * Inline errors by field; an empty object means the form can be saved.
 * `extraLinks` errors are keyed by the row's index in the cleaned list.
 */
export function validateManualJob(input) {
  const errors = {}
  if (!String(input?.title ?? '').trim()) errors.title = 'Enter the job title.'
  if (!String(input?.company ?? '').trim()) errors.company = 'Enter the company.'
  const hasUrl = Boolean(String(input?.jobUrl ?? '').trim())
  if (!hasUrl && !String(input?.description ?? '').trim()) {
    errors.jobUrl = 'Enter a Job URL or paste the job description.'
    errors.description = 'Paste the job description, or enter a Job URL.'
  }
  if (hasUrl && !normalizeJobUrl(input.jobUrl)) errors.jobUrl = 'Enter a full link starting with http:// or https://.'
  if (String(input?.sourceUrl ?? '').trim() && !normalizeJobUrl(input.sourceUrl)) {
    errors.sourceUrl = 'Enter a full link starting with http:// or https://.'
  }
  const linkErrors = {}
  cleanExtraLinks(input?.extraLinks).forEach((row, index) => {
    if (!normalizeJobUrl(row.url)) linkErrors[index] = 'Enter a full link starting with http:// or https://.'
  })
  if (Object.keys(linkErrors).length) errors.extraLinks = linkErrors
  return errors
}

const hostOf = (url) => {
  try {
    return new URL(url).host.toLowerCase().replace(/^www\./, '')
  } catch {
    return ''
  }
}

/**
 * The record to store. It has no score, no salaryMonthlyEur and no isRemote: those are set by scoring or stay
 * unknown. `salary` is the text as typed, the same field the other jobs carry the ad's pay in.
 */
export function buildManualJob(input, { now = new Date(), id = `manual-${globalThis.crypto.randomUUID()}` } = {}) {
  const stamp = now.toISOString()
  const jobUrl = String(input.jobUrl ?? '').trim()
  const job = {
    jobId: id,
    title: input.title.trim(),
    company: input.company.trim(),
    description: String(input.description ?? '').trim(),
    location: String(input.location ?? '').trim(),
    jobUrl,
    site: hostOf(jobUrl),
    provider: 'manual',
    manualEntry: true,
    status: 'new',
    createdAt: stamp,
    firstSeen: stamp,
    lastSeen: stamp,
    scrapedAt: stamp,
  }
  const salary = String(input.salary ?? '').trim()
  if (salary) job.salary = salary
  const sourceUrl = String(input.sourceUrl ?? '').trim()
  if (sourceUrl) job.sourceUrl = sourceUrl
  const notes = String(input.notes ?? '').trim()
  if (notes) job.notes = notes
  const extraLinks = cleanExtraLinks(input.extraLinks)
  if (extraLinks.length) job.extraLinks = extraLinks
  return job
}

/** The form fields of a stored manual job, as the Add job form holds them (the Edit form starts from this). */
export function formFromJob(job) {
  return {
    title: job?.title ?? '',
    company: job?.company ?? '',
    description: job?.description ?? '',
    jobUrl: job?.jobUrl ?? '',
    sourceUrl: job?.sourceUrl ?? '',
    location: job?.location ?? '',
    salary: job?.salary ?? '',
    notes: job?.notes ?? '',
    extraLinks: (job?.extraLinks || []).map((row) => ({ url: row?.url ?? '', label: row?.label ?? '' })),
  }
}

/** Changing any of these changes what scoring reads; the others (links, notes, Source URL, Job URL) do not. */
export const RESCORE_FIELDS = ['title', 'company', 'description', 'location', 'salary']

/** `validateManualJob`, plus: the ad text of a scored job can be replaced but not removed (its score is based on it). */
export function validateEditedJob(input, stored) {
  const errors = validateManualJob(input)
  if (String(stored?.description ?? '').trim() && !String(input?.description ?? '').trim()) {
    errors.description = 'Replace the description instead of removing it: the score is based on it.'
  }
  return errors
}

const sameLinks = (a, b) => JSON.stringify(a) === JSON.stringify(b)

/**
 * What an edit changes in the stored record, compared with the trimmed values already stored. An emptied optional field
 * is `undefined` (the field is removed). `rescore` is true when something scoring reads changed; `urlChanged` when the
 * Job URL points at a different posting (the identity key differs), which is when the duplicate check runs.
 * @returns {{ patch: object, rescore: boolean, urlChanged: boolean }}
 */
export function editChanges(input, stored) {
  const patch = {}
  const optional = new Set(['location', 'salary', 'sourceUrl', 'notes', 'jobUrl', 'description'])
  for (const field of ['title', 'company', 'description', 'location', 'jobUrl', 'salary', 'sourceUrl', 'notes']) {
    const next = String(input?.[field] ?? '').trim()
    if (next !== String(stored?.[field] ?? '').trim()) patch[field] = next || (optional.has(field) ? undefined : next)
  }
  const links = cleanExtraLinks(input?.extraLinks)
  if (!sameLinks(links, cleanExtraLinks(stored?.extraLinks))) patch.extraLinks = links.length ? links : undefined
  if ('jobUrl' in patch) patch.site = hostOf(patch.jobUrl ?? '')
  return {
    patch,
    rescore: RESCORE_FIELDS.some((field) => field in patch),
    urlChanged: 'jobUrl' in patch && identityJobUrl(patch.jobUrl) !== identityJobUrl(stored?.jobUrl),
  }
}
