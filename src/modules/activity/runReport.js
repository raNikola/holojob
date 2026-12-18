// The plain-text (markdown) report of one run, built from the run record the API returned, never from the rendered screen: it holds every
// issue, every search row and every board the record holds, whether or not the details are open. One function builds it; Copy and Download
// both use it. Only counts, titles of searches, source names and reasons go in: no profile data and no ad text.
import { sourceLabel } from '../sources/sourceLabel.js'
import {
  GROUP_TITLES, STEP_TITLES, NOT_RECORDED, NUMBER_HELP, PROOF_HELP, SEARCH_NOTE, SEARCH_STATE_LABELS, SOURCE_NEW_NOTE,
  completeReadText, engineLines, filterReasonText, formatDuration, formatTime, harvestedText, ledgerText, paidSummary, pickedText, proofView,
  protectedSummary, savedText, scoringText, searchStatesText, searchWindowText, show, sourceStatusLabel, stagingText, statusLabel, statusSentence,
  triggerLabel, watchedText, paidSteps, stepStopWords, hasDiscovery, walkText,
} from './runView.js'

const cell = (value) => String(value ?? '').replace(/\r?\n/g, ' ').replace(/\|/g, '\\|').trim()

/** A markdown table whose columns are padded to one width, so it reads as plain text too. */
export function markdownTable(head, rows) {
  const all = [head, ...rows].map((row) => row.map(cell))
  const widths = head.map((_, i) => Math.max(3, ...all.map((row) => row[i].length)))
  const line = (row) => `| ${row.map((text, i) => text.padEnd(widths[i])).join(' | ')} |`
  return [line(all[0]), `| ${widths.map((w) => '-'.repeat(w)).join(' | ')} |`, ...all.slice(1).map(line)].join('\n')
}

/** holojob-run-20261209T143000Z.md: the run's start time, sortable. A run without a usable start time is named by its id. */
export function runReportFileName(run) {
  const at = Date.parse(run?.startedAt ?? '')
  const stamp = Number.isNaN(at) ? String(run?.runId ?? 'unknown').replace(/[^0-9A-Za-z]/g, '') : new Date(at).toISOString().replace(/\.\d+Z$/, 'Z').replace(/[-:]/g, '')
  return `holojob-run-${stamp}.md`
}

function headerLines(run) {
  const started = run.startedAt ? `${formatTime(run.startedAt)} (${run.startedAt})` : NOT_RECORDED
  const duration = run.status === 'running' ? 'in progress' : formatDuration(run.durationSeconds)
  const out = [`# Holojob run ${run.runId ?? ''}`.trim(), '', `- Started: ${started}`, `- Status: ${statusLabel(run.status, run)}`, `- Trigger: ${triggerLabel(run.trigger)}`, `- Duration: ${duration}`]
  const sentence = statusSentence(run)
  if (sentence) out.push(`- ${sentence}`)
  return out
}

const lower = (text) => text.charAt(0).toLowerCase() + text.slice(1)

/** The LinkedIn-style searches that hit the results cap: how many, how many were cut into narrower ones and how many were not. */
function cappedFigures(source) {
  const capped = source.searchStates?.capped
  if (!Number.isFinite(capped)) return null
  const cs = source.engine?.capSplits
  if (cs && (Number.isFinite(cs.splitCount) || Number.isFinite(cs.noSplitCount))) return { capped, split: cs.splitCount ?? 0, notSplit: cs.noSplitCount ?? 0 }
  const rows = (source.searches ?? []).filter((row) => row.kind !== 'split' && row.state === 'capped')
  return { capped, split: rows.filter((row) => row.splitBy).length, notSplit: rows.filter((row) => !row.splitBy).length }
}

/** Facts only, from the run record: no advice, no reading of what they mean. A line with no data behind it is left out. */
function summaryLines(run, recommendedNow = null) {
  const lines = []
  const steps = paidSteps(run)
  const paid = run.paid
  const stops = [...new Set(steps.filter(([, , step]) => step.stopped).map(([, , step]) => stepStopWords(step)))]
  lines.push(`Outcome: ${statusLabel(run.status, run)}.${paid ? (stops.length ? ` Paid steps stopped by: ${stops.join('; ')}.` : ' No limit stopped a paid step.') : ''}`)

  if (paid) {
    const spend = []
    if (paid.spentUsd !== null && paid.spentUsd !== undefined) spend.push(paid.limits && Number.isFinite(paid.limits.usd) ? `$${paid.spentUsd.toFixed(4)} of the $${paid.limits.usd.toFixed(2)} run limit` : `$${paid.spentUsd.toFixed(4)} (no run limit set)`)
    if (Number.isFinite(paid.ads)) spend.push(paid.limits && Number.isFinite(paid.limits.ads) ? `${paid.ads.toLocaleString()} of the ${paid.limits.ads.toLocaleString()} ads-per-run limit` : `${adCount(paid.ads)} (no ads-per-run limit set)`)
    if (spend.length) lines.push(`Spend: ${spend.join('; ')}.`)
  }

  if (recommendedNow) lines.push(`${recommendedNow}.`) // the list as the Jobs screen has it when the report is made; the walk's own count follows
  const list = []
  for (const [group, key, step] of steps) {
    if (Number.isFinite(step.target)) list.push(`${lower(walkText(step))} (${lower(GROUP_TITLES[group] ?? group)}, ${lower(STEP_TITLES[key])})`)
  }
  const waiting = {}
  for (const [group, key, step] of steps) {
    if (!Number.isFinite(step.target) && Number.isFinite(step.waiting) && step.waiting > 0) (waiting[key] ??= []).push(`${lower(GROUP_TITLES[group] ?? group)} ${step.waiting.toLocaleString()}`)
  }
  const waits = Object.entries(waiting).map(([key, parts]) => `${lower(STEP_TITLES[key])}: ${parts.join(', ')}`)
  if (list.length || waits.length) lines.push(`List: ${[...list, ...(waits.length ? [`ads waiting per step and group: ${waits.join('; ')}`] : [])].join('; ')}.`)

  const fresh = (run.sources ?? []).filter((source) => Number.isFinite(source.new)).map((source) => `${sourceLabel(source.name)} ${source.new.toLocaleString()}`)
  if (fresh.length) lines.push(`New ads per source: ${fresh.join(', ')}.`)
  for (const source of run.sources ?? []) {
    const caps = cappedFigures(source)
    if (caps) lines.push(`${sourceLabel(source.name)} searches that hit the results cap: ${caps.capped}; split: ${caps.split}, not split: ${caps.notSplit}.`)
  }

  const open = []
  const unproven = (run.sources ?? []).filter((source) => source.status !== 'skipped' && proofView(source.proof).state === 'not_proven').map((source) => sourceLabel(source.name))
  if (unproven.length) open.push(`sources not proven: ${unproven.join(', ')}`)
  const failedSteps = (run.steps ?? []).filter((step) => step.status === 'failed').map((step) => step.name)
  if (failedSteps.length) open.push(`steps that failed: ${failedSteps.join(', ')}`)
  const failedAds = steps.filter(([, , step]) => step.failed > 0).map(([group, key, step]) => `${lower(STEP_TITLES[key])} (${lower(GROUP_TITLES[group] ?? group)}) ${adCount(step.failed)}`)
  if (failedAds.length) open.push(`ads whose paid call failed: ${failedAds.join(', ')}`)
  if (open.length) lines.push(`Not confirmed: ${open.join('; ')}.`)
  return ['## Summary', '', ...lines.map((line) => `- ${line}`)]
}

const adCount = (n) => `${n.toLocaleString()} ${n === 1 ? 'ad' : 'ads'}`

function limitsLines(run) {
  const paid = paidSummary(run)
  if (!paid) return []
  return ['## Limits and spend', '', paid.headline, '', ...(paid.lines.length ? paid.lines.map((line) => `- ${line}`) : ['No paid step is recorded.'])]
}

function stepLines(run) {
  const steps = run.steps ?? []
  if (!steps.length) return []
  return ['## Steps', '', ...steps.map((step) => `- ${step.name}: ${step.status}${Number.isInteger(step.exitCode) && step.exitCode !== 0 ? ` (exit code ${step.exitCode})` : ''}`)]
}

function figureLines(run) {
  const help = Object.fromEntries(NUMBER_HELP)
  const c = run.counts ?? {}
  const rows = [['Returned', c.returned], ['Filtered out', c.filteredOut], ['Collected', c.collected], ['Saved', c.saved], ['New', c.new], ['Refreshed', c.refreshed]]
  const out = ['## Numbers', '', markdownTable(['Figure', 'Value', 'Meaning'], rows.map(([label, value]) => [label, show(value), help[label]])), '', savedText({ ...run, counts: c })]
  const imp = run.import
  if (imp && (imp.duplicatesRemoved !== null || imp.rejected !== null)) {
    out.push(`Duplicates merged: ${show(imp.duplicatesRemoved)}. Cross-posts merged: ${show(imp.crosspostsMerged)}. Ads rejected as not whole: ${show(imp.rejected)}.`)
  }
  return out
}

function sourceRow(source) {
  const reasons = filterReasonText(source.filterReasons, Infinity)
  const filtered = reasons && reasons !== NOT_RECORDED ? `${show(source.filteredOut)} (${reasons})` : show(source.filteredOut)
  const problem = source.error ? `Error: ${source.error}` : source.skipReason ? `Skipped: ${source.skipReason}` : 'None'
  const time = [source.startedAt ? formatTime(source.startedAt) : NOT_RECORDED, source.durationSeconds === null || source.durationSeconds === undefined ? '' : formatDuration(source.durationSeconds)].filter(Boolean).join(', ')
  return [sourceLabel(source.name), sourceStatusLabel(source.status), show(source.returned), filtered, show(source.collected), show(source.new), proofView(source.proof).label, problem, time]
}

/** The text under the table for one source: the proof reasons, every board that is not proven, the text check, the complete-read line. */
function sourceDetailLines(source) {
  const proof = proofView(source.proof)
  const lines = proof.lines.map((line) => `Proof: ${line}`)
  const boards = source.proof?.boards ?? []
  const open = boards.filter((board) => board.state !== 'proven')
  if (boards.length) lines.push(`${boards.length - open.length} of ${boards.length} boards proven${open.length ? '. Boards that are not:' : '.'}`)
  for (const board of open) lines.push(`  - ${board.board}: ${proofView(board).lines.join('; ') || 'Not proven'}${board.detail ? ` (${board.detail})` : ''}`)
  if (source.boardsFailed?.length) lines.push(`Boards that failed: ${source.boardsFailed.join(', ')}`)
  const tc = source.textCheck
  if (tc && tc.examined > 0) lines.push(`Text check: ${tc.examined} title misses examined, ${tc.kept} kept${tc.kept > 0 ? ` (${tc.byText} by a phrase in the text, ${tc.noText} with no text)` : ''}`)
  const complete = completeReadText(source.completeRead)
  if (complete) lines.push(complete)
  return lines
}

function sourcesLines(run) {
  const sources = run.sources ?? []
  if (!sources.length) return ['## Sources', '', 'No source is recorded for this run.']
  const out = ['## Sources', '', markdownTable(['Source', 'Status', 'Returned', 'Filtered out', 'Collected', 'New', 'Proof', 'Error or skip reason', 'Time'], sources.map(sourceRow))]
  for (const source of sources) {
    const lines = sourceDetailLines(source)
    if (lines.length) out.push('', `### ${sourceLabel(source.name)}`, '', ...lines.map((line) => (line.startsWith('  ') ? line : `- ${line}`)))
  }
  out.push('', SOURCE_NEW_NOTE, PROOF_HELP)
  return out
}

function searchNotes(row) {
  const notes = []
  if (row.splitBy) notes.push(`cut by ${row.splitBy} into ${show(row.pieces)} searches${row.piecesSkipped ? `, ${row.piecesSkipped} not run (extra-search budget)` : ''}`)
  if (row.retried) notes.push('retried once')
  if (row.roundCount) notes.push('whole-page size (note)')
  return notes.join('; ')
}

/** One block per source that recorded searches, a harvest, a watchlist or an engine (LinkedIn, Stapply, board lists), with every search row. */
function searchBlocks(run) {
  const blocks = []
  for (const source of run.sources ?? []) {
    const states = searchStatesText(source.searchStates)
    const harvested = harvestedText(source.harvested)
    const watched = watchedText(source.watched)
    const engine = engineLines(source)
    if (!states && !harvested && !watched && engine.length === 0) continue
    const rows = source.searches ?? []
    const block = [`## ${sourceLabel(source.name)} searches`, '']
    for (const line of [states, harvested, watched, ...engine]) if (line) block.push(`- ${line}`)
    if (rows.length) {
      block.push('', markdownTable(['Search', 'State', 'Read', 'Kept', 'New', 'Picked', 'Window', 'Notes'], rows.map((row) => [
        `${row.kind === 'split' ? 'Narrower: ' : ''}${row.term} @ ${row.location}`, SEARCH_STATE_LABELS[row.state] ?? SEARCH_STATE_LABELS.unknown,
        show(row.read), show(row.kept), show(row.new), pickedText(row), searchWindowText(row), searchNotes(row),
      ])))
    }
    if (states) block.push('', SEARCH_NOTE)
    blocks.push(block)
  }
  return blocks
}

function protectedLines(run) {
  const left = protectedSummary(run)
  if (!left) return []
  return ['## Applied, Saved and Keep ads', '', left.headline, ...left.lines.map((line) => `- ${line.text}`)]
}

function issueLines(run) {
  const issues = run.issues ?? []
  if (!run.issuesCount && !issues.length) return ['## Issues', '', 'No errors or warnings.']
  const out = ['## Issues', '', ...issues.map((issue, i) => `${i + 1}. ${issue.level === 'error' ? 'Error' : 'Warning'}: ${issue.source ? `${sourceLabel(issue.source)}: ` : ''}${issue.message}`)]
  if (run.issuesCount > issues.length) out.push('', `Only the first ${issues.length} of ${run.issuesCount} issues are held in the run history.`)
  return out
}

/** The whole report as markdown text. `run` is one entry of the API's run list. */
export function buildRunReport(run, { recommendedNow = null } = {}) {
  const discovered = hasDiscovery(run)
  const blocks = [
    headerLines(run),
    summaryLines(run, recommendedNow),
    limitsLines(run),
    stepLines(run),
    // A run with no discovery has no numbers, sources, ledger effect or staging to report (owner decision 2026-12-09).
    discovered ? figureLines(run) : [],
    discovered ? sourcesLines(run) : [],
    ...(discovered ? searchBlocks(run) : []),
    protectedLines(run),
    ['## Effect', '', ...(discovered ? [`- Ledger effect: ${ledgerText(run)}`] : []), `- Scoring: ${scoringText(run)}`, ...(discovered ? [`- Staging: ${stagingText(run)}`] : [])],
    issueLines(run),
  ]
  return `${blocks.filter((block) => block.length).map((block) => block.join('\n')).join('\n\n')}\n`
}

/** Copy on plain http too: the clipboard API needs a secure context, so a hidden textarea and execCommand are the fallback. Resolves true or false. */
export async function copyText(text) {
  try {
    if (globalThis.navigator?.clipboard?.writeText && globalThis.isSecureContext !== false) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch { /* fall through to the textarea */ }
  try {
    const area = document.createElement('textarea')
    area.value = text
    area.setAttribute('readonly', '')
    area.style.cssText = 'position:fixed;top:0;left:0;opacity:0'
    document.body.appendChild(area)
    area.select()
    const ok = document.execCommand('copy')
    document.body.removeChild(area)
    return ok
  } catch {
    return false
  }
}

export function downloadText(text, fileName) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/markdown;charset=utf-8' }))
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = fileName
  document.body.appendChild(anchor)
  anchor.click()
  document.body.removeChild(anchor)
  URL.revokeObjectURL(url)
}
