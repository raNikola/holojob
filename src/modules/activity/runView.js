// What the Activity screen says about a run, in one place. Pure: the API's answer in, words out. It shows what the API returned and
// invents nothing: a value the API says is null is "Not recorded", never 0, and a proof the record never held is not "Not proven".
import reasons from '../../data/proofReasons.json'
import skipReasons from '../../data/scheduleSkipReasons.json'
import { cancelledText } from '../jobs/rescrapeRun.js'

export const NOT_RECORDED = 'Not recorded'

export const STATUS_LABELS = {
  ok: 'OK', waiting: 'Completed, ads waiting', partial: 'Partial', failed: 'Failed', skipped: 'Skipped', running: 'Running', interrupted: 'Interrupted', cancelled: 'Cancelled', unknown: 'Unknown',
}
export const TRIGGER_LABELS = { manual: 'Manual', pipeline: 'Pipeline', scheduled: 'Scheduled', unknown: 'Unknown' }
export const SOURCE_STATUS_LABELS = { ok: 'OK', partial: 'Partly read', failed: 'Failed', skipped: 'Skipped', unfinished: 'Unfinished', unknown: 'Unknown' }
export const SOURCE_STATUS_TONES = { ok: 'high', partial: 'medium', failed: 'warn', skipped: 'low', unfinished: 'medium', unknown: 'low' }

/** The six numbers, each with its one-line help. The same words are used wherever a number is named. */
export const NUMBER_HELP = [
  ['Returned', 'Ads the source gave us, before your search rules were applied.'],
  ['Filtered out', 'Returned ads your search rules dropped (role, location, country).'],
  ['Collected', 'Ads that passed your rules and were written to staging.'],
  ['Saved', 'Ads written to your list: collected, whole, and not duplicates. It includes ads you already had.'],
  ['New', 'Saved ads that were never seen before.'],
  ['Refreshed', 'Saved ads you already had, seen again.'],
]
export const SOURCE_NEW_NOTE = 'Per-source "New" is counted after duplicates are merged, under the source of the copy that was kept, so the sources\' "New" do not add up to the run\'s "New".'
export const PROOF_HELP = '"Proven" means this run may count toward Stale and, for a board, toward closing an ad. It does not mean the run was good.'
export const RETENTION_NOTE = 'Records older than 90 days are removed, and the run history is not part of a backup.'

/** A count the API gave, or "Not recorded". null and undefined are never a number. */
export function show(value) {
  return Number.isFinite(value) ? value.toLocaleString() : NOT_RECORDED
}

export function formatTime(iso) {
  const date = iso ? new Date(iso) : null
  return date && !Number.isNaN(date.getTime()) ? date.toLocaleString() : NOT_RECORDED
}

export function formatDuration(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return NOT_RECORDED
  if (seconds < 60) return `${seconds} s`
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ${seconds % 60} s`
  return `${Math.floor(seconds / 3600)} h ${Math.floor((seconds % 3600) / 60)} min`
}

/** The badge words. A run that completed with ads left behind a limit says how many: "Completed, 12 ads waiting". */
export function statusLabel(status, run) {
  const { queue, shortfall } = waitingFigures(run)
  if (status === 'waiting' && queue > 0) return `Completed, ${queue.toLocaleString()} ${queue === 1 ? 'ad' : 'ads'} waiting`
  if (status === 'waiting' && shortfall > 0) return `Completed, ${shortfall.toLocaleString()} short of the target`
  return STATUS_LABELS[status] ?? STATUS_LABELS.unknown
}
export const RUN_TYPE_LABELS = { full: 'Run full pipeline', pending: 'Process pending jobs', expiry: 'Check expired ads', recalculate: 'Recalculate scores', storage: 'Storage change', legacy: 'Earlier run' }
/**
 * Whether the run looked for ads. Process pending jobs and Recalculate scores run no discovery, so a run record has no numbers, sources, ledger effect or staging to
 * show for them (owner decision 2026-12-09); a full run, and an earlier record of unknown type, keep them.
 */
export const hasDiscovery = (run) => !['pending', 'recalculate', 'expiry', 'storage'].includes(run?.runType)
/** Old records carry no type: they are named by what they are, never dropped (`run.runType` is the history's own mapping by record shape). */
export const runTypeLabel = (run) => RUN_TYPE_LABELS[run?.runType] ?? RUN_TYPE_LABELS.legacy

/**
 * What the run came to, in the owner's words. A limit that stopped paid work, a source or step that did not finish, a phase that was skipped, a run that
 * finished with warnings, and a real error are different things and are told apart here (owner brief 2026-12-09):
 *   success · limit (a limit stopped paid work; it keeps its own outcome and the waiting count) · partial · skipped_phase · warning (done, but something went wrong: `wentWrong`) · error · cancelled · running.
 */
export const OUTCOME_LABELS = { success: 'OK', limit: 'Limit reached', partial: 'Partial', skipped_phase: 'Phase skipped', warning: 'OK with warnings', error: 'Error', cancelled: 'Cancelled', running: 'Running' }
export const OUTCOME_TONES = { success: 'high', limit: 'medium', partial: 'medium', skipped_phase: 'low', warning: 'medium', error: 'warn', cancelled: 'medium', running: 'derived' }
export const OUTCOME_IDS = Object.keys(OUTCOME_LABELS)
/**
 * Whether something actually went wrong in a run that finished (owner decision 2026-12-09): a source failed, a paid step failed or a paid call on an ad failed, a step
 * failed, or the record holds an error. Informational issues (a limit reached, a source that kept its ads because all were filtered out, "Not proven", skipped phases, ads waiting)
 * are not this: they are told elsewhere on the card and are not "warnings".
 */
export function wentWrong(run) {
  if ((run?.sources ?? []).some((source) => source.status === 'failed' || source.error)) return true
  if ((run?.steps ?? []).some((step) => step.status === 'failed')) return true
  if ((run?.issues ?? []).some((issue) => issue.level === 'error')) return true
  const groups = run?.paid?.groups ?? {}
  return Object.values(groups).some((steps) => Object.values(steps ?? {}).some((step) => Number.isFinite(step?.failed) && step.failed > 0))
}

export function outcomeOf(run) {
  switch (run?.status) {
    case 'running': return 'running'
    case 'cancelled': return 'cancelled'
    case 'failed': case 'interrupted': case 'unknown': return 'error'
    case 'waiting': return 'limit'
    case 'partial': return 'partial'
    case 'skipped': return 'skipped_phase'
    default: break
  }
  if ((run?.steps ?? []).some((step) => step.status === 'skipped')) return 'skipped_phase'
  return wentWrong(run) ? 'warning' : 'success'
}
/** The badge words: a limit says how many ads wait (`statusLabel`); every other outcome has its own label. */
export const outcomeLabel = (run) => (isSkippedOccurrence(run) ? 'Skipped' : ['limit', 'error'].includes(outcomeOf(run)) ? statusLabel(run.status, run) : OUTCOME_LABELS[outcomeOf(run)])

const STEP_WORDS = { discovery: 'Discovery', classification: 'Classification', reading: 'Reading', fit: 'Fit assessment', jobops: 'job-ops fit score', 'fit-line': 'Fit line', 'scoring-prepare': 'Scoring preparation', engine: 'Engine fill', scoring: 'Scoring' }
const STEP_STATE_WORDS = { ok: 'done', failed: 'failed', skipped: 'skipped', running: 'running', waiting: 'done, ads waiting', partial: 'partly done', cancelled: 'cancelled', interrupted: 'interrupted', unknown: 'not recorded' }
/** One line per step the run ran, from its record, in run order: "Reading: done". A recalculation says how many ads it scored. */
export function stepLines(run) {
  return (run?.steps ?? []).map((step) => {
    const base = `${STEP_WORDS[step.name] ?? step.name}: ${STEP_STATE_WORDS[step.status] ?? step.status}`
    return step.name === 'scoring' && Number.isFinite(run.scoring?.jobs) ? `${base} (${run.scoring.jobs.toLocaleString()} ads)` : base
  })
}

/** The cost line of a card: what the paid steps spent, or that none ran. */
export const costText = (run) => (Number.isFinite(run?.paid?.spentUsd) ? `$${run.paid.spentUsd.toFixed(2)} spent` : run?.runType === 'recalculate' ? 'Free: local scoring' : run?.runType === 'expiry' ? 'Free: public pages only' : 'No paid step recorded')

/** The history after the owner's two filters (run type, outcome); an empty value is "all". */
export const filterRuns = (runs, { type = '', outcome = '' } = {}) => runs.filter((run) => (!type || (run.runType ?? 'legacy') === type) && (!outcome || outcomeOf(run) === outcome))

export const triggerLabel = (trigger) => TRIGGER_LABELS[trigger] ?? TRIGGER_LABELS.unknown
/** "Scheduled" and, when the owner named the schedule, "Scheduled: Morning". */
export const triggerText = (run) => (run?.trigger === 'scheduled' && run.schedule?.name ? `${triggerLabel('scheduled')}: ${run.schedule.name}` : triggerLabel(run?.trigger))
/** A skipped scheduled occurrence: it started nothing, so the figures of a run do not apply. */
export const isSkippedOccurrence = (run) => Boolean(run?.schedule?.skipReason)
export const sourceStatusLabel = (status) => SOURCE_STATUS_LABELS[status] ?? SOURCE_STATUS_LABELS.unknown

/** "Saved 455 (3 new, 452 already known and refreshed)". A cancelled run adds that nothing else changed. */
export function savedText(run) {
  const { saved, new: added, refreshed } = run.counts
  const tail = run.status === 'cancelled' ? '. Nothing else changed.' : ''
  // The cancel outcome itself says nothing was saved (the step had to be killed, or the cancel came before anything was collected).
  if (!Number.isFinite(saved) && run.status === 'cancelled' && run.cancel?.outcome === 'stopped_nothing_imported') return `Nothing was saved${tail}`
  if (!Number.isFinite(saved)) return `Saved: ${NOT_RECORDED}`
  const parts = Number.isFinite(added) && Number.isFinite(refreshed) ? ` (${added.toLocaleString()} new, ${refreshed.toLocaleString()} already known and refreshed)` : ''
  return `Saved ${saved.toLocaleString()}${parts}${tail}`
}

/** The short form for a run's row: "455 (3 new)". */
export function savedShort(run) {
  const { saved, new: added } = run.counts
  if (!Number.isFinite(saved)) return NOT_RECORDED
  return Number.isFinite(added) ? `${saved.toLocaleString()} (${added.toLocaleString()} new)` : saved.toLocaleString()
}

// The limit that stopped a paid step, as the owner reads it (the codes are python run_budget.STOP_CODES; `cap` is an older record's).
const STOP_WORDS = {
  run_usd: 'the run spend limit in Settings was reached',
  run_ads: 'the ads-per-run limit in Settings was reached',
  daily: 'the daily AI budget was reached',
  monthly: 'the monthly AI budget was reached',
  call_cap: 'a paid call limit was reached',
  failures: 'three calls in a row failed',
  gate: 'the AI budget gate refused the next call',
  unset: 'run limit not set in Settings',
  engine_not_allowed: 'engine fill not allowed in Settings',
  fit_not_allowed: 'fit assessment not allowed in Settings',
  jobops_not_allowed: 'job-ops fit score not allowed in Settings',
  not_sent: 'nothing could be sent (no price for the model, no profile for the privacy scan, or an error)',
  no_report: 'the step ended without reporting what it did',
  safety_cap: 'the safety cap of ads per run was reached',
  cap: 'the spending cap or the ad limit was reached',
}
// Why a step could not send (`cause`, python run_rescrape.NOT_SENT_WORDS). A record without it keeps the general words above.
const NOT_SENT_WORDS = {
  no_active_list: 'the Active list could not be built',
  no_price: 'no price is known for the selected model',
  no_profile: 'there is no profile or intelligence for the privacy scan',
  no_model: 'no AI model is selected in Settings',
  no_prompt: 'the stored prompt copy is not usable',
  matching_setup: 'matching could not be set up (profile or model)',
  engine_setup: 'the engine could not be set up',
  error: 'the step failed with an error',
}
export const stepStopWords = (step) => (step.stopped === 'not_sent' && NOT_SENT_WORDS[step.cause] ? `nothing could be sent: ${NOT_SENT_WORDS[step.cause]}` : STOP_WORDS[step.stopped] ?? step.stopped)
// The same limits as a noun phrase, for "stopped by ...".
const STOP_SHORT = { run_usd: 'the run spend limit', run_ads: 'the ads-per-run limit', daily: 'the daily AI budget', monthly: 'the monthly AI budget', call_cap: 'the paid call limit', safety_cap: 'the safety cap of ads per run' }
// The priority groups, in the order the passes run: the same one budget is spent on them in this order.
const GROUP_ORDER = ['protected', 'new', 'rank', 'existing', 'backlog', 'all']
export const GROUP_TITLES = { protected: 'Applied, Saved and Keep ads', new: 'New ads', rank: 'Down the rank', existing: 'Existing Strong/Possible ads', backlog: 'Backlog' }
export const STEP_TITLES = { classification: 'Classification', reading: 'Reading', fit: 'Fit assessment', jobops: 'job-ops fit score', engine: 'Engine fill' }
const DONE_WORDS = { classification: 'classified', reading: 'read', fit: 'assessed', jobops: 'scored', engine: 'filled' }
const adWord = (n) => `${n.toLocaleString()} ${n === 1 ? 'ad' : 'ads'}`

/** The walk down the rank reads until `target` ads are in the list: its "waiting" is what is still missing to the target, not a queue of ads. */
const hasTarget = (step) => Number.isFinite(step?.target)
const shortOfTarget = (step) => Math.max(0, step.target - (Number.isFinite(step.inList) ? step.inList : 0))

/**
 * The walk's own progress (owner brief 2026-12-14): how many ads it counted before it stopped, never the size of the Recommended window (that is `recommendedNowText`,
 * read from the list). "Walk progress 31 of 200, stopped by the ads-per-run limit".
 */
export function walkText(step) {
  const stop = step.stopped ? `, stopped by ${STOP_SHORT[step.stopped] ?? stepStopWords(step)}` : ''
  return `Walk progress ${(step.inList ?? 0).toLocaleString()} of ${step.target.toLocaleString()}${stop}`
}

/**
 * The Recommended window as the Jobs screen has it now, from the list route's own counts (`counts.stats`: `recommendedWindow`, `recommendedExtras`, `matchTarget`).
 * Null while the figures are not read. It is the list as it stands when the screen is opened, not a figure recorded by the run.
 */
export function recommendedNowText(stats) {
  if (!stats || !Number.isFinite(stats.recommendedWindow)) return null
  const of = Number.isFinite(stats.matchTarget) ? ` of ${stats.matchTarget.toLocaleString()}` : ''
  const plus = stats.recommendedExtras > 0 ? `, plus ${stats.recommendedExtras.toLocaleString()} Saved/Keep` : ''
  return `Recommended window now ${stats.recommendedWindow.toLocaleString()}${of}${plus}`
}

/** The run's paid steps as { steps: [[group, key, step]] } in pass order, for the lines and the summary. */
export function paidSteps(run) {
  const groups = run?.paid?.groups
  if (!groups) return []
  return GROUP_ORDER.flatMap((group) => Object.entries(groups[group] ?? {}).flatMap(([key, step]) => (step ? [[group, key, step]] : [])))
}

/** Ads left behind a limit (a real queue, per step) and how far the list is short of its target (a gap, kept apart so it is never read as a queue). */
export function waitingFigures(run) {
  const steps = paidSteps(run)
  let shortfall = 0
  let gapWaiting = 0 // the target steps' own "waiting": counted in the run's total, taken out of the queue here
  let stepQueue = 0
  for (const [, , step] of steps) {
    if (hasTarget(step)) {
      shortfall += shortOfTarget(step)
      gapWaiting += Number.isFinite(step.waiting) ? step.waiting : 0
    } else if (Number.isFinite(step.waiting)) stepQueue += step.waiting
  }
  const total = run?.paid?.waiting
  return { queue: Number.isFinite(total) ? Math.max(0, total - gapWaiting) : stepQueue, shortfall }
}

/**
 * What a run's paid steps did, from the one `paid` block of its record: a headline (limit, spend, distinct ads) and one line per step
 * (done, failed, spend, "Stopped: <limit>, N ads waiting"). Null for a run with none.
 */
export function paidSummary(run) {
  const paid = run.paid
  if (!paid) return null
  const limit = paid.limits
    ? `Run limit: $${paid.limits.usd?.toFixed(2) ?? '?'} and ${paid.limits.ads ?? '?'} ads.`
    : 'Run limit not set in Settings: the paid steps spent nothing.'
  const spent = paid.spentUsd === null ? '' : ` Spent $${paid.spentUsd.toFixed(4)} on ${adWord(paid.ads ?? 0)}.`
  const lines = GROUP_ORDER.flatMap((group) => Object.entries(paid.groups?.[group] ?? {}).flatMap(([key, step]) => {
    if (!step) return []
    const parts = [`${Number.isFinite(step.done) ? step.done : 0} ${DONE_WORDS[key]}`]
    if (step.failed) parts.push(`${step.failed} failed (tried again next run)`)
    // A target step says how far the walk got and how far the list is short of its target; "waiting" would read as a queue of ads.
    const gap = hasTarget(step) ? `, ${shortOfTarget(step).toLocaleString()} short of the target (a gap to fill, not a queue)` : Number.isFinite(step.waiting) ? `, ${adWord(step.waiting)} waiting` : ''
    const stop = step.stopped && !hasTarget(step) ? ` Stopped: ${stepStopWords(step)}${gap}.` : ''
    const below = Number.isFinite(step.belowLine) && step.belowLine > 0 ? ` ${adWord(step.belowLine)} below the fit line, not sent.` : ''
    const over = Number.isFinite(step.overCeiling) && step.overCeiling > 0 ? ` ${adWord(step.overCeiling)} outside the reading ceiling (the top scores), not read.` : ''
    const matched = step.matched ? ` ${adWord(step.matched)} matched against your profile.` : ''
    const inList = hasTarget(step) ? ` ${walkText(step)}${gap}.` : ''
    const off = step.matchingOff ? ' Matching is off in Settings: no candidate data was sent.' : ''
    return [`${GROUP_TITLES[group] ? `${GROUP_TITLES[group]}: ` : ''}${STEP_TITLES[key]}: ${parts.join(', ')}.${matched}${inList}${off}${stop}${below}${over}`]
  }))
  const line = Object.entries(paid.fitLine ?? {}).map(([group, fit]) => {
    const where = GROUP_TITLES[group] ?? group
    const next = 'are open to reading'
    return fit.applied ? ` ${where}: fit line ${fit.line}, ${adWord(fit.atOrAbove)} at or above it ${next}.`
      : ` ${where}: no fit line applied (no stored job-ops scores: reading read nothing).`
  }).join('')
  return { headline: `${limit}${spent}${line}`, lines }
}

/**
 * The expiry check's one record per run (owner brief 2026-12-11): per source how many pages were read, how many ads it closed, how many answers were unclear and how many
 * could not be read. Null when the run did not run it. An unclear answer or an error never closes an ad.
 */
export function expirySummary(run) {
  const block = run?.expiry
  if (!block) return null
  if (block.enabled === false) return { headline: 'Expiry check: switched off in Settings, Sources.', lines: [] }
  const ad = (n) => `${n} ${n === 1 ? 'ad' : 'ads'}`
  const lines = (block.bySource ?? []).map((one) => `${one.source}: ${one.checked} read, ${one.closed} closed, ${one.unclear} unclear, ${one.errors} errors${one.stopped ? ' (the site asked to slow down, so it was not asked again this run)' : ''}`)
  const skipped = block.skipped ?? {}
  if (skipped.expiry_cap) lines.push(`${ad(skipped.expiry_cap)} left for a later run: the limit of pages per run was reached.`)
  if (skipped.expiry_recent) lines.push(`${ad(skipped.expiry_recent)} not asked: checked recently.`)
  return { headline: `Expiry check: ${block.checked} of ${ad(block.candidates)} read, ${block.closed} closed as expired at the source.`, lines }
}

const PROTECTED_STEP_WORDS = { jobops: 'job-ops score', classification: 'classification', reading: 'reading', matching: 'match', engine: 'engine fill', expiry: 'expiry check' }
const PROTECTED_REASON_WORDS = {
  closed: 'the ad is closed',
  not_listed: 'the ad is no longer in the scored job list',
  no_text: 'the ad has no text',
  privacy: 'your name, e-mail, phone or a link of yours is in the ad text (or there is no profile to check it), so it was not sent',
  limit_unset: 'the run limit is not set in Settings',
  jobops_off: 'the job-ops score is not allowed in Settings',
  engine_off: 'engine fill is not allowed in Settings',
  engine_tier: 'engine fill takes Strong and Possible ads only',
  blocked: 'the ad is Blocked',
  outside: 'the ad is outside your allowed locations or excluded by the regional rules',
  no_score: 'it has no job-ops score yet',
  below_line: 'its job-ops score is below the fit line',
  no_class: 'the classification answer gave no usable class and is not asked again',
  qualify_off: 'matching is not allowed in Settings',
  run_limit: "the run's limit was reached",
  budget: 'the AI budget refused the call',
  failed: 'a call failed (tried again next run)',
  not_sent: 'the step could not send',
  cancelled: 'the run was cancelled',
  not_reached: 'the run did not complete it',
  expiry_cap: "the expiry check's limit of pages per run was reached",
  expiry_rate: 'the site asked to slow down, so it was not asked again this run',
  expiry_unclear: 'the site gave an answer that does not say whether the ad is still open',
  expiry_error: 'the page could not be read (the ad stays open)',
  expiry_unsupported: 'its source has no safe way to tell whether an ad has expired',
  expiry_recent: 'it was checked recently',
}

/**
 * The Applied, Saved and Keep ads a run left unfinished for an unexpected reason, one line per ad, and one count line for the expected states. Null
 * when the run did not check or left none.
 */
export function protectedSummary(run) {
  const block = run.protectedAds
  if (!block) return null
  if (block.unavailable) {
    const why = { active_list: ': the Active list could not be built', error: ': the check failed with an error' }[block.why] ?? ''
    return { headline: `Applied, Saved and Keep ads: this run could not check whether any was left out${why}.`, lines: [] }
  }
  const expected = Object.entries(block.expected ?? {}).filter(([, n]) => n > 0)
  // Expected states are one count line: nothing went wrong, and nothing is silent.
  const counted = expected.length ? `Expected: ${expected.map(([reason, n]) => `${n} because ${PROTECTED_REASON_WORDS[reason]}`).join(', ')}.` : ''
  if (!block.left?.length) return counted ? { headline: `Applied, Saved and Keep ads: nothing unexpected was left out. ${counted}`, lines: [] } : null
  const total = block.left.length + (block.more ?? 0)
  const lines = block.left.map((ad) => {
    const reasons = new Map()
    for (const { step, reason } of ad.items) reasons.set(reason, [...(reasons.get(reason) ?? []), PROTECTED_STEP_WORDS[step]])
    const why = [...reasons].map(([reason, steps]) => `no ${steps.join(', ')}: ${PROTECTED_REASON_WORDS[reason]}`).join('; ')
    return { key: ad.jobId, text: `${ad.title ?? 'Untitled ad'}${ad.company ? ` (${ad.company})` : ''}: ${why}.` }
  })
  if (block.more) lines.push({ key: 'more', text: `And ${block.more} more.` })
  return { headline: `${total} of your Applied, Saved and Keep ads ${total === 1 ? 'is' : 'are'} not fully processed.${counted ? ` ${counted}` : ''}`, lines }
}

/** An old record of the retired Fit 3 classification (owner decision 2026-12-10): shown as history only, no new run writes one. Null for any other run. */
export function classificationSentence(run) {
  const c = run.classification
  if (!c) return null
  const money = c.spentUsd === null ? '' : ` Spent $${c.spentUsd.toFixed(4)}${c.capUsd === null ? '' : ` of the $${c.capUsd.toFixed(2)} cap`}.`
  const classified = Number.isFinite(c.classified) ? c.classified : 0
  const left = Number.isFinite(c.left) ? c.left : 0
  const stop = c.stopped ? ` Stopped: ${STOP_WORDS[c.stopped]}.` : ''
  const rest = left > 0 ? ` ${left} ${left === 1 ? 'ad stays' : 'ads stay'} "not available".` : ''
  const failed = c.failed ? ` ${c.failed} could not be classified and will be tried again.` : ''
  const refused = c.privacyRefused ? ` ${c.privacyRefused} not sent (privacy scan).` : ''
  const anchoring = c.anchoringFailed ? ` ${c.anchoringFailed} ads already have an answer whose role could not be confirmed; they are not called again.` : ''
  return `Role classification: ${classified} of ${show(c.candidates)} new ads classified.${money}${stop}${rest}${failed}${refused}${anchoring}`
}

/** The sentence under a run's badge when the badge alone does not say enough. Null when it does. */
export function statusSentence(run) {
  if (run.classification) return classificationSentence(run)
  switch (run.status) {
    case 'waiting':
      if (run.schedule?.freeOnly) return `The ${run.schedule.freeOnly === 'daily' ? 'daily' : 'monthly'} paid budget was used up, so only the free steps ran. The ads that wait for a paid step are counted below.`
      return 'The run finished, but a limit stopped some work and the ads that waited are counted below. The next run continues with them; nothing already paid for is repeated.'
    case 'cancelled':
      return cancelledText(run.cancel ? { ...run.cancel, saved: run.cancel.saved ?? run.counts.saved } : undefined)
    case 'interrupted':
      return run.inferred
        ? 'The record says this run was still going, but nothing is holding the run lock, so it stopped without finishing. It is not resumed.'
        : 'This run stopped without finishing (it was killed, or the server restarted). It is not resumed.'
    case 'skipped':
      if (run.schedule?.skipReason) return skipReasons[run.schedule.skipReason]
      return 'Every source was skipped, so nothing was searched.'
    case 'failed':
      return run.import?.nothingSaved === 'no_usable_source' ? 'No source gave a usable result, so nothing was imported and the job list was not changed.' : 'This run failed. The issues below say where.'
    case 'partial':
      return run.paid ? 'A source did not finish, or a paid step failed. The issues below say which.' : 'Some sources did not finish or did not read everything. The sources below say which.'
    case 'running':
      return 'This run is in progress. Refresh to see where it is.'
    default:
      return run.cancel?.outcome === 'imported_before_cancel' ? 'The cancel came after the jobs were saved, so the scrape counts. Scoring was skipped.' : null
  }
}

/** The reason code as words. A code this build has no text for is shown as itself, never as nothing. */
export function reasonText(code) {
  return reasons[code]?.text || `Reason code: ${code}`
}

/** A proof as the screen shows it: one of three states, and the reasons. */
export function proofView(proof) {
  // Only the two states the API names are claims; anything else, including no data, is Not recorded and never Not proven.
  if (!proof || (proof.state !== 'proven' && proof.state !== 'not_proven')) return { state: 'not_recorded', label: NOT_RECORDED, tone: 'low', lines: [] }
  const lines = (proof.codes ?? []).map(reasonText)
  if (proof.state === 'proven') return { state: 'proven', label: 'Proven', tone: 'high', lines }
  return { state: 'not_proven', label: 'Not proven', tone: 'medium', lines: lines.length ? lines : ['Not proven (the reason was not recorded)'] }
}

/** The complete-read line of a source whose listing read is checked without being used to close ads. Null when nothing was recorded. */
export function completeReadText(read) {
  if (!read || typeof read !== 'object') return null
  if (read.complete === true) return 'Listing read in full (the number of ads read equals the total the site reports). Not used to close ads yet.'
  const why = (read.codes ?? []).map(reasonText).join('; ')
  return `Listing not proven complete${why ? `: ${why}` : ''}. Not used to close ads yet.`
}

const FILTER_LABELS = {
  title_not_matched: "Title didn't match", search_terms_not_matched: "Search terms didn't match", location_not_matched: "Location didn't match",
  country_not_matched: "Country didn't match", not_listed: "Not listed on the company's board", no_detail_text: 'Full ad text could not be read',
  detail_cap: 'Full ad text not read: over the limit for one run', too_old: 'Posted longer ago than the age limit', title_excluded: 'Title had an excluded word', other: 'Other reasons',
}
const humanise = (code) => `${code.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase())}`

/** The biggest reasons a source's ads were filtered out: "Title didn't match: 400, Location didn't match: 22 and 1 more". */
export function filterReasonText(reasonCounts, limit = 3) {
  if (!reasonCounts) return NOT_RECORDED
  const entries = Object.entries(reasonCounts).sort((a, b) => b[1] - a[1])
  if (!entries.length) return null
  const top = entries.slice(0, limit).map(([code, number]) => `${FILTER_LABELS[code] ?? humanise(code)}: ${number.toLocaleString()}`)
  return entries.length > limit ? `${top.join(', ')} and ${entries.length - limit} more` : top.join(', ')
}

const STEP_LABELS = { ok: 'Finished', failed: 'Failed', running: 'Running', cancelled: 'Cancelled', interrupted: 'Interrupted', skipped: 'Skipped', partial: 'Partial', unknown: 'Unknown' }

/** What happened to scoring in this run, from the steps the API returned. */
export function scoringText(run) {
  const step = run.steps.find((one) => one.name === 'scoring')
  if (step) return STEP_LABELS[step.status] ?? STEP_LABELS.unknown
  if (run.status === 'cancelled') return 'Skipped because the run was cancelled'
  if (run.cancel?.outcome === 'imported_before_cancel') return 'Skipped because the cancel came after the jobs were saved'
  const discovery = run.steps.find((one) => one.name === 'discovery')
  if (discovery && discovery.status !== 'ok') return 'Not run, because discovery did not finish'
  return NOT_RECORDED
}

export function stagingText(run) {
  const parts = []
  if (run.staging.ok === true) parts.push('Saved correctly')
  else if (run.staging.ok === false) parts.push('Staging failed: this run was not fully saved')
  else parts.push(NOT_RECORDED)
  if (run.incompleteCommit) parts.push('A save of the job files was left incomplete')
  return parts.join('. ')
}

/** The ledger effect, in words. Only an ordinary import closes or marks anything; a cancelled run changes nothing but what it saved. */
export function ledgerText(run) {
  if (!run.import) return NOT_RECORDED
  if (run.import.kind === 'partial') return 'Nothing else changed: no ad was closed, marked absent or reopened.'
  if (run.import.kind === 'nothing') return run.import.nothingSaved === 'no_usable_source' ? 'No source gave a usable result, so nothing was imported and the job list was not changed.' : 'Nothing was saved, so nothing changed.'
  if (run.import.kind === 'refused') return 'The import was refused, so nothing changed.'
  const ledger = run.import.ledger
  if (!ledger) return NOT_RECORDED
  const closed = Number.isFinite(ledger.closed) ? ledger.closed : null
  const absent = Number.isFinite(ledger.absent) ? ledger.absent : null
  const reopened = Number.isFinite(ledger.reopened) ? ledger.reopened : null
  const base = [['closed', closed], ['marked absent', absent], ['reopened', reopened]].map(([word, number]) => `${number === null ? NOT_RECORDED : number.toLocaleString()} ${word}`).join(', ')
  const held = heldText(run.import.held)
  return held ? `${base}. ${held}` : base
}

const HELD_LABELS = [
  ['keptFailedBoard', 'kept open because its board failed'],
  ['keptEmptyBoard', 'kept open because its board answered empty'],
  ['keptSourceNotRun', 'kept open because its source did not run'],
  ['keptUnproven', 'kept open because the read was not proven complete'],
  ['keptBoardNotRead', 'kept open because its board was not read'],
  ['listedButFiltered', 'still listed but dropped by a filter'],
]

/** Why ads were not closed, in words. Empty when the run recorded nothing or every count is zero. */
export function heldText(held) {
  if (!held) return ''
  return HELD_LABELS.filter(([key]) => Number.isFinite(held[key]) && held[key] > 0).map(([key, label]) => `${held[key].toLocaleString()} ${label}`).join(', ')
}

// ---- Search states and harvested boards (discovery reliability) ----

export const SEARCH_STATE_LABELS = {
  complete: 'Complete', capped: 'Hit the results cap', rate_limited: 'Rate limited (HTTP 429)', failed: 'Could not be read', unknown: 'Unknown',
}
export const SEARCH_STATE_TONES = { complete: 'high', capped: 'medium', rate_limited: 'warn', failed: 'warn', unknown: 'low' }
export const SEARCH_NOTE = 'Only "Complete" means a search read everything its window holds. A search that hit the cap is cut into narrower ones; it counts as covered only when every piece was complete. A whole-page count (10, 20, ...) is a note, not a state: LinkedIn answers in pages and a short last page is the normal case.'

/** "44 searches (44 planned, 0 narrower): 41 complete, 3 hit the results cap. 18 answers had a whole-page size (note only)." */
export function searchStatesText(states) {
  if (!states) return null
  const parts = []
  if (states.complete) parts.push(`${states.complete} complete`)
  if (states.capped) parts.push(`${states.capped} hit the results cap`)
  if (states.rate_limited) parts.push(`${states.rate_limited} rate limited (HTTP 429)`)
  if (states.failed) parts.push(`${states.failed} could not be read`)
  const total = states.base + states.narrower
  const head = `${total} searches (${states.base} planned, ${states.narrower} narrower)`
  const tail = states.roundCount ? ` ${states.roundCount} answers had a whole-page size (note only).` : ''
  return `${head}: ${parts.join(', ') || 'none ran'}.${tail}`
}

/** "12 h since the last complete run, with overlap", or "78 h (no complete read recorded for this search)": a capped search records no complete read, so it keeps the default window. */
export function searchWindowText(row) {
  if (!Number.isFinite(row.windowHours)) return NOT_RECORDED
  return row.windowBasis === 'since_last' ? `${row.windowHours} h since the last complete run, with overlap` : `${row.windowHours} h (no complete read recorded for this search)`
}

/** Why a search ran: a base search is a planned one (never picked); a narrower one carries the reason the extra-search ranking chose it. */
export function pickedText(row) {
  if (row.kind !== 'split') return 'Planned'
  return typeof row.picked === 'string' && row.picked ? row.picked : NOT_RECORDED
}

/** "Harvested boards: 7 read, 1 failed; they held 120 postings and 4 passed the filters." */
export function harvestedText(harvested) {
  if (!harvested) return null
  const read = harvested.boards - harvested.failed
  return `Harvested boards: ${read} read${harvested.failed ? `, ${harvested.failed} failed` : ''}; they held ${harvested.read} postings and ${harvested.kept} passed the filters.`
}

/** "Watched companies' boards: 2 read; they held 30 postings and 3 passed the filters." Null when no watched board was in the run. */
export function watchedText(watched) {
  if (!watched) return null
  const read = watched.boards - watched.failed
  return `Watched companies' boards: ${read} read${watched.failed ? `, ${watched.failed} failed` : ''}; they held ${watched.read} postings and ${watched.kept} passed the filters.`
}

const count = (value) => (Number.isFinite(value) ? value.toLocaleString() : '0')
const FETCH_MODE_WORDS = { title_only: 'title only (no ad page is read)', after_title_filter: 'after the title filter', all: 'all ads, title misses included' }

/** "Newest entry in the dataset: 2026-12-01 14:30 UTC, 20 h before this run." Said plainly when the dataset's time could not be read. */
function datasetFreshness(engine, source) {
  const newest = Date.parse(engine?.datasetNewest ?? '')
  if (Number.isNaN(newest)) return 'Newest entry in the dataset: not known.'
  const stamp = new Date(newest).toISOString().slice(0, 16).replace('T', ' ')
  const at = Date.parse(source?.startedAt ?? '')
  if (Number.isNaN(at)) return `Newest entry in the dataset: ${stamp} UTC.`
  const hours = Math.max(0, (at - newest) / 3_600_000)
  return `Newest entry in the dataset: ${stamp} UTC, ${hours < 1 ? 'under an hour' : hours < 48 ? `${Math.round(hours)} h` : `${Math.round(hours / 24)} days`} before this run.`
}

/**
 * The share of a LinkedIn engine's HTTP requests that were answered 429, over searches and descriptions together, from the counts the run record already holds
 * (`searchHttpAttempts`, `searchAbsorbed429`, `descriptions.httpAttempts`, `descriptions.absorbed429`). The searches or details that ENDED on a 429 (`final429`) are not
 * added: they are counted apart and may be the last of the same answers. Null when no request count was recorded. The record holds no wait time, so none is shown.
 */
export function rateLimitShare(engine) {
  const d = engine?.descriptions ?? {}
  const parts = [engine?.searchHttpAttempts, d.httpAttempts].filter(Number.isFinite)
  const requests = parts.reduce((sum, n) => sum + n, 0)
  if (!parts.length || requests <= 0) return null
  const answered429 = [engine?.searchAbsorbed429, d.absorbed429].filter(Number.isFinite).reduce((sum, n) => sum + n, 0)
  return { requests, answered429, percent: Math.round((answered429 / requests) * 1000) / 10 }
}

/** Lines about the engine behind a source (run record `engine`): the LinkedIn engine and its description fetch, or the Stapply query. [] when there is none. */
export function engineLines(source) {
  const engine = source?.engine
  if (!engine) return []
  if (engine.name === 'stapply') {
    const d = engine.descriptions || {}
    return [
      `Stapply dataset: window ${count(engine.windowHours)} h (${engine.windowBasis === 'since_last' ? 'since the last complete run, with overlap' : 'no earlier complete run'}); ${count(engine.queried)} matched the title words and the places${engine.rowCapHit ? ` (row cap ${count(engine.rowCap)} reached)` : ''}. ${datasetFreshness(engine, source)}`,
      `Of those: ${count(engine.knownInLedger)} already in the list (left alone), ${count(engine.placeDropped)} outside the places, ${count(engine.roleDropped)} dropped by the role filter, ${count(engine.tooOld)} older than the ${count(engine.maxAgeDays)}-day age limit (by the posting date; an ad with no reliable date is kept), ${count(engine.noMoment)} with no usable date. Windowed by the moment the dataset first saw the ad: ${count(engine.uuidMoment)} ads (${count(engine.postedAt)} by the posting date where that moment was missing).`,
      `Descriptions: ${count(d.missing)} ads had no text; ${count(d.attempted)} pages read (cap ${count(d.cap)}), ${count(d.fetched)} gave text.${d.regionalNoFetch ? ` ${count(d.regionalNoFetch)} ads the regional rules exclude were not read${d.regionalInferred ? ` (${count(d.regionalInferred)} of them inferred from a US city location with no remote mark)` : ''}.` : ''}`,
    ]
  }
  const lines = [`LinkedIn engine: ${engine.name === 'jobdrop' ? 'JobDrop' : 'JobSpy'}${engine.deferred ? ', descriptions read after the title filter' : ''}.`]
  if (engine.name === 'jobdrop') {
    lines.push(`Searches: ${count(engine.searchHttpAttempts)} HTTP requests; ${count(engine.searchAbsorbed429)} answers of 429 were retried by the library, ${count(engine.searchFinal429)} searches ended on a 429.`)
  }
  const share = rateLimitShare(engine)
  if (share) lines.push(`LinkedIn requests: ${count(share.requests)} in all (searches and descriptions), ${count(share.answered429)} answered 429 (${share.percent}%), each retried by the library.`)
  if (engine.searchesSkippedByPlace) lines.push(`Terms kept for some places: ${count(engine.searchesSkippedByPlace)} searches were not made because a place is searched with only some of the terms (discovery config locationTerms).`)
  if (engine.watchedCompanyIds) lines.push(`Watchlist: ${count(engine.watchedCompanyIds)} LinkedIn company ids searched once per search term (rows marked "watchlist" below).`)
  const cs = engine.capSplits
  if (cs && (cs.splitCount || cs.noSplitCount)) {
    const named = (rows) => rows.slice(0, 6).map((r) => `${r.term} @ ${r.location}`).join('; ')
    lines.push(`Capped searches split: ${count(cs.splitCount)}${cs.split?.length ? ` (${named(cs.split)}${cs.splitCount > 6 ? '; ...' : ''})` : ''}.`)
    if (cs.noSplitCount) lines.push(`Capped searches with no split, the extra-search budget ran out: ${count(cs.noSplitCount)} (${named(cs.noSplit)}${cs.noSplitCount > 6 ? '; ...' : ''}).`)
  }
  const d = engine.descriptions
  if (d) {
    lines.push(`Reading the ad text: ${FETCH_MODE_WORDS[d.mode] || 'after the title filter'}${d.regionalNoFetch ? `; ${count(d.regionalNoFetch)} ads the regional rules exclude were saved without a request${d.regionalInferred ? ` (${count(d.regionalInferred)} of them inferred from a US city location with no remote mark)` : ''}` : ''}.`)
    lines.push(`Descriptions: ${count(d.attempted)} requested (cap ${count(d.cap)}), ${count(d.fetched)} gave text, ${count(d.noText)} gave none; ${count(d.httpAttempts)} HTTP requests, ${count(d.absorbed429)} answers of 429 retried, ${count(d.final429)} ended on a 429.`)
    lines.push(`Not read: ${count(d.notAttemptedCap)} over the cap, ${count(d.notAttemptedStop)} after a stop${d.stopped ? ` (${d.stopped})` : ''}; ${count(d.searchesNotComplete)} searches not complete because of them. ${count(d.titleMissNoText)} title misses with no stored text were dropped without a request.`)
  }
  return lines
}
