// Activity cards (owner brief 2026-12-09): the outcomes are told apart, a recalculation and an old record read as what they are, the two filters narrow the history.
import { describe, expect, it } from 'vitest'
import { costText, filterRuns, outcomeLabel, outcomeOf, runTypeLabel, stepLines } from '../../src/modules/activity/runView.js'

const run = (over = {}) => ({ runType: 'full', status: 'ok', issuesCount: 0, steps: [], counts: {}, paid: null, ...over })

describe('outcomes', () => {
  it.each([
    [{ status: 'ok' }, 'success'],
    [{ status: 'ok', issuesCount: 2, issues: [{ level: 'warning', source: 'lever', message: '12 ads kept (read 12, all filtered out); nothing was closed for this source' }] }, 'success'],
    [{ status: 'ok', issuesCount: 1, issues: [{ level: 'error', source: 'lever', message: 'HTTPError 503' }] }, 'warning'],
    [{ status: 'ok', sources: [{ name: 'jobspy', status: 'failed' }] }, 'warning'],
    [{ status: 'ok', paid: { groups: { new: { reading: { done: 3, failed: 1 } } } } }, 'warning'],
    [{ status: 'ok', steps: [{ name: 'reading', status: 'failed' }] }, 'warning'],
    [{ status: 'waiting', issuesCount: 1, issues: [{ level: 'error', message: 'x' }] }, 'limit'],
    [{ status: 'ok', steps: [{ name: 'engine', status: 'skipped' }] }, 'skipped_phase'],
    [{ status: 'waiting' }, 'limit'],
    [{ status: 'partial' }, 'partial'],
    [{ status: 'failed' }, 'error'],
    [{ status: 'interrupted' }, 'error'],
    [{ status: 'cancelled' }, 'cancelled'],
    [{ status: 'running' }, 'running'],
  ])('%j is %s', (over, expected) => expect(outcomeOf(run(over))).toBe(expected))

  it('a real error keeps its own word, and a limit says how many ads wait', () => {
    expect(outcomeLabel(run({ status: 'interrupted' }))).toBe('Interrupted')
    expect(outcomeLabel(run({ status: 'failed' }))).toBe('Failed')
    expect(outcomeLabel(run({ status: 'waiting', paid: { waiting: 12, groups: { new: { reading: { waiting: 12 } } } } }))).toBe('Completed, 12 ads waiting')
    expect(outcomeLabel(run({ status: 'ok', issuesCount: 1, issues: [{ level: 'warning', message: 'informational' }] }))).toBe('OK')
    expect(outcomeLabel(run({ status: 'ok', sources: [{ name: 'a', status: 'failed' }] }))).toBe('OK with warnings')
  })
})

describe('informational issues are not warnings (owner decision 2026-12-09)', () => {
  const informational = [
    'board holycode answered with 4 ads; its open ads were kept', '30 ads kept (read 30, all filtered out); nothing was closed for this source',
    'Stopped: the run spend limit in Settings was reached, 12 ads waiting (Reading, new ads)', 'Every source was skipped: no source searched in this run',
  ]
  it('a finished run whose issues are all warnings of that kind is OK, whatever their number', () => {
    const issues = informational.map((message) => ({ level: 'warning', source: null, message }))
    expect(outcomeOf(run({ status: 'ok', issuesCount: issues.length, issues, sources: [{ name: 'lever', status: 'ok', error: null, skipReason: null }], paid: { groups: { new: { reading: { done: 3, failed: 0, waiting: 12 } } } } }))).toBe('success')
  })
})

describe('run types and steps', () => {
  it('names the three runs and shows an old record as an earlier run, never hides it', () => {
    expect(['full', 'pending', 'recalculate', 'legacy', undefined].map((runType) => runTypeLabel({ runType })))
      .toEqual(['Run full pipeline', 'Process pending jobs', 'Recalculate scores', 'Earlier run', 'Earlier run'])
  })

  it('one line per step, and a recalculation says it is free and how many ads it scored', () => {
    const recalculation = run({ runType: 'recalculate', steps: [{ name: 'scoring', status: 'ok' }], scoring: { jobs: 13160 } })
    expect(stepLines(recalculation)).toEqual(['Scoring: done (13,160 ads)'])
    expect(costText(recalculation)).toBe('Free: local scoring')
    expect(costText(run({ paid: { spentUsd: 1.234 } }))).toBe('$1.23 spent')
    expect(stepLines(run({ steps: [{ name: 'reading', status: 'ok' }, { name: 'fit', status: 'failed' }] }))).toEqual(['Reading: done', 'Fit assessment: failed'])
  })
})

describe('the filters', () => {
  const runs = [run({ runId: 'a' }), run({ runId: 'b', runType: 'pending', status: 'waiting' }), run({ runId: 'c', runType: undefined, status: 'failed' }), run({ runId: 'd', runType: 'recalculate' })]
  const ids = (filters) => filterRuns(runs, filters).map((r) => r.runId)

  it('narrow by run type, by status, and by both; empty means all, and an old record is the "Earlier run" type', () => {
    expect(ids({})).toEqual(['a', 'b', 'c', 'd'])
    expect(ids({ type: 'pending' })).toEqual(['b'])
    expect(ids({ type: 'legacy' })).toEqual(['c'])
    expect(ids({ outcome: 'error' })).toEqual(['c'])
    expect(ids({ type: 'full', outcome: 'limit' })).toEqual([])
  })
})

// A record as the orchestrator writes it, through the real projection into the Analytics "Latest run" group: no figure may silently read "—" because a name differs.
describe('the latest-run figures from a real record', async () => {
  const { project } = await import('../../scripts/run-history.js')
  const { latestRunFigures } = await import('../../src/modules/jobs/analyticsView.js')

  it('read the projected paid block, sources and duration', () => {
    const record = {
      runId: 'abc', status: 'ok', orchestrator: 'rescrape', runType: 'full', trigger: 'manual', startedAt: '2026-12-08T10:00:00Z', finishedAt: '2026-12-08T10:30:00Z',
      sources: [{ name: 'jobspy', status: 'ok', returned: 10, collected: 10 }, { name: 'infostud', status: 'skipped' }],
      steps: [{ name: 'discovery', status: 'ok' }, { name: 'reading', status: 'ok' }],
      paid: { limits: { usd: 2, ads: 300 }, spentUsd: 1.5, ads: 120, waiting: 0, groups: { new: { reading: { candidates: 10, done: 10, failed: 0, waiting: 0, spentUsd: 1.5, ads: 10 } } } },
      import: { saved: 5, new: 5, refreshed: 0 },
    }
    const figures = latestRunFigures([project(record, { alive: false })])
    const by = Object.fromEntries(figures.rows.map((row) => [row.label, row.value]))
    expect(by['New jobs']).toBe(5)
    expect(by['Sources read']).toBe(2)
    expect(by['Ads sent to a paid step']).toBe(120)
    expect(by.Spent).toBe('$1.50')
    expect(by['Paid steps']).toBe(1)
    expect(by.Duration).not.toBeNull()
    expect(figures.title).toContain('Run full pipeline')
  })
})
