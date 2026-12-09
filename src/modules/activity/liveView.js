// The live view of a running run (S7c), as pure functions: what to show from the record and the events the API returned.
import { formatDuration, show, sourceStatusLabel } from './runView.js'

export const CANCEL_REQUESTED_TEXT = 'Cancel requested. The run stops at its next safe point.'
export const CANCEL_CONFIRM_TEXT = 'Cancel this run? The ads it has already collected are saved and nothing else changes. Scoring is skipped.'
const PENDING = '–'

/** The source rows of a running run: the record's rows, and the sources the events say are being read or just ended. */
export function liveSourceRows(run, events) {
  const rows = new Map()
  for (const source of run?.sources ?? []) {
    rows.set(source.name, { name: source.name, state: sourceStatusLabel(source.status), reading: false, returned: show(source.returned), collected: show(source.collected) })
  }
  for (const event of events ?? []) {
    if (!event.source) continue
    if (event.type === 'source_start' && !rows.has(event.source)) rows.set(event.source, { name: event.source, state: 'Reading…', reading: true, returned: PENDING, collected: PENDING })
    if (event.type === 'source_end' && !(run?.sources ?? []).some((one) => one.name === event.source)) {
      rows.set(event.source, { name: event.source, state: sourceStatusLabel(event.status), reading: false, returned: show(event.read), collected: show(event.kept) })
    }
  }
  return [...rows.values()]
}

/** "Running for 2 min 10 s", as of `receivedAt` (the time of the last answer), so it moves only when the page hears from the server. */
export function elapsedText(run, receivedAt) {
  const started = run?.startedAt ? Date.parse(run.startedAt) : NaN
  if (Number.isNaN(started) || !receivedAt) return null
  return `Running for ${formatDuration(Math.max(0, Math.round((receivedAt - started) / 1000)))}`
}

const STEP_WORDS = { scoring: 'Scoring the jobs', classification: 'Classifying new ads', reading: 'Reading ads', fit: 'Assessing fit', jobops: 'Scoring ads with job-ops', 'fit-line': 'Choosing the ads to read', 'scoring-prepare': 'Scoring for the engine', engine: 'Filling the engine' }

/** Which step the run is in, from the record's steps. */
export function currentStepText(run) {
  const step = (run?.steps ?? []).find((one) => one.status === 'running')
  if (!step) return null
  return STEP_WORDS[step.name] ?? 'Reading the sources'
}

/**
 * The step a run with no discovery is in, from its event log (owner decision 2026-12-09): the last step that started and has not ended or been skipped, in the same words as
 * `currentStepText`; with none open, the record's own running step. Null when there is neither (the run is starting, or between steps).
 */
export function currentStepFromEvents(run, events) {
  const open = []
  for (const event of events ?? []) {
    if (event.type === 'step_start' && event.step) open.push(event.step)
    else if ((event.type === 'step_end' || event.type === 'step_skipped') && event.step) {
      const at = open.lastIndexOf(event.step)
      if (at >= 0) open.splice(at, 1)
    }
  }
  const step = open[open.length - 1]
  return step ? STEP_WORDS[step] ?? 'Working' : currentStepText(run)
}

/**
 * What the server's answer to a cancel request means for the screen. `requested`: the request is on file and the run is still going, so nothing
 * is claimed about it stopping. `settled`: the run was not (or is no longer) running, so the screen refreshes. `refused`: nothing happened.
 */
export function classifyCancel({ status, body }) {
  if (status === 202 || body?.result === 'cancel_already_requested') return { kind: 'requested', message: CANCEL_REQUESTED_TEXT }
  if (status === 200) return { kind: 'settled', message: body?.message || 'This run is no longer running. Nothing changed.' }
  return { kind: 'refused', message: body?.message || `The cancel was not accepted (status ${status}). Nothing changed.` }
}
