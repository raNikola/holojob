// A run with no discovery (Process pending jobs, Recalculate scores) has no numbers, sources, ledger effect or staging to show (owner decision 2026-12-09), and its live
// panel names the step it is in, from the event log, instead of "No source has reported yet". A full run keeps all of it.
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import RunDetails from '../../src/components/activity/RunDetails.jsx'
import { ToastProvider } from '../../src/context/ToastContext.jsx'
import { currentStepFromEvents } from '../../src/modules/activity/liveView.js'
import { buildRunReport } from '../../src/modules/activity/runReport.js'
import { hasDiscovery } from '../../src/modules/activity/runView.js'

const base = (runType) => ({
  runId: 'r1', runType, status: 'ok', trigger: 'manual', inferred: false, startedAt: '2026-12-09T14:30:00.000Z', finishedAt: '2026-12-09T14:50:00.000Z', durationSeconds: 1200,
  steps: [{ name: 'scoring', status: 'ok', exitCode: 0 }], classification: null, cancel: null, incompleteCommit: false, staging: { ok: true }, paid: null,
  counts: { returned: null, filteredOut: null, collected: null, saved: null, new: null, refreshed: null }, import: null, sources: [], issuesCount: 0, issues: [],
})
const SECTIONS = ['## Numbers', '## Sources', 'Ledger effect', 'Staging']

describe('the report and the details of a run with no discovery', () => {
  it.each(['pending', 'recalculate'])('%s: no Numbers, Sources, Ledger effect or Staging, but Scoring stays', (type) => {
    const report = buildRunReport(base(type))
    for (const word of SECTIONS) expect(report).not.toContain(word)
    expect(report).toContain('Scoring:')
    const html = renderToString(createElement(ToastProvider, null, createElement(RunDetails, { run: base(type) })))
    for (const word of ['Numbers for this run', 'Sources', 'Ledger effect', 'Staging', 'Not recorded']) expect(html).not.toContain(word)
    expect(html).toContain('Scoring')
  })

  it.each(['full', 'legacy', undefined])('%s: a run that looks for ads keeps every part', (type) => {
    const report = buildRunReport(base(type))
    for (const word of SECTIONS) expect(report).toContain(word)
    const html = renderToString(createElement(ToastProvider, null, createElement(RunDetails, { run: base(type) })))
    for (const word of ['Numbers for this run', 'Ledger effect', 'Staging']) expect(html).toContain(word)
  })

  it('hasDiscovery: only the two runs that read no source lack it', () => {
    expect(['full', 'pending', 'recalculate', 'legacy', undefined].map((type) => hasDiscovery({ runType: type }))).toEqual([true, false, false, true, true])
  })
})

describe('the step of a run with no discovery, from its event log', () => {
  const ev = (type, step) => ({ type, step })
  it('is the last step started and not yet ended', () => {
    expect(currentStepFromEvents({ steps: [] }, [ev('run_start'), ev('step_start', 'jobops')])).toBe('Scoring ads with job-ops')
    expect(currentStepFromEvents({ steps: [] }, [ev('step_start', 'jobops'), ev('step_end', 'jobops'), ev('step_start', 'scoring-prepare')])).toBe('Scoring for the engine')
  })
  it('a skipped or ended step is not the current one; none open is null', () => {
    expect(currentStepFromEvents({ steps: [] }, [ev('step_start', 'reading'), ev('step_skipped', 'reading')])).toBeNull()
    expect(currentStepFromEvents({ steps: [] }, [])).toBeNull()
    expect(currentStepFromEvents(null, null)).toBeNull()
  })
  it('the event log is read first; with no step open there, the record\'s own running step stands in', () => {
    expect(currentStepFromEvents({ steps: [{ name: 'scoring', status: 'running' }] }, [ev('step_start', 'jobops')])).toBe('Scoring ads with job-ops')
    expect(currentStepFromEvents({ steps: [{ name: 'scoring', status: 'running' }] }, [])).toBe('Scoring the jobs')
  })
})
