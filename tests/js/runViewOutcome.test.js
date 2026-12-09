// Activity cards (owner brief 2026-12-09): the outcomes are told apart, a recalculation and an old record read as what they are, the two filters narrow the history.
import { describe, expect, it } from 'vitest'
import { costText, filterRuns, outcomeLabel, outcomeOf, runTypeLabel, stepLines } from '../../src/modules/activity/runView.js'

const run = (over = {}) => ({ runType: 'full', status: 'ok', issuesCount: 0, steps: [], counts: {}, paid: null, ...over })

describe('outcomes', () => {
  it.each([
    [{ status: 'ok' }, 'success'],
    [{ status: 'ok', issuesCount: 2 }, 'warning'],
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
    expect(outcomeLabel(run({ status: 'ok', issuesCount: 1 }))).toBe('OK with warnings')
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
