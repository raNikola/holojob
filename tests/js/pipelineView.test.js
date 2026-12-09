// The Pipeline tab's data (owner brief 2026-12-09): the limits are Settings', the strip reads the shared counts and the last run's record.
import { describe, expect, it } from 'vitest'
import { healthTiles, lastPaidRun, limitsOf, readingTarget, stripOf } from '../../src/modules/jobs/pipelineView.js'

describe('the limits', () => {
  it('are Settings\' numbers, and a field that is not a number is not set', () => {
    expect(limitsOf({ runLimitUsd: 2.5, runLimitAds: 300, matchTarget: 200 })).toEqual({ usd: 2.5, ads: 300, target: 200 })
    expect(limitsOf({ runLimitUsd: '', runLimitAds: null })).toEqual({ usd: null, ads: null, target: null })
    expect(limitsOf(undefined)).toEqual({ usd: null, ads: null, target: null })
  })
})

describe('the strip', () => {
  const run = { runType: 'full', status: 'waiting', finishedAt: '2026-12-08T10:00:00Z', paid: { waiting: 62, groups: { rank: { reading: { target: 200, inList: 150, waiting: 50 } }, new: { classification: { waiting: 12 } } } } }

  it('takes the counts from the shared figures and the rest from the last run that did paid work', () => {
    const runs = [{ runType: 'recalculate', status: 'ok' }, { runType: 'full', status: 'running' }, run, { runType: 'full', status: 'ok' }]
    expect(lastPaidRun(runs)).toBe(run)
    const strip = stripOf({ figures: { active: { total: 13160, notMatched: 6925 } }, run })
    expect(strip).toMatchObject({ total: 13160, notMatched: 6925, lastRunAt: '2026-12-08T10:00:00Z', lastRunType: 'full', target: { inList: 150, target: 200 } })
    expect(strip.waiting).toBe(12) // the 50 the walk is short of its target is a gap, not a queue
  })

  it('says nothing it does not know', () => {
    expect(stripOf({ figures: null, run: null })).toEqual({ lastRunAt: null, lastRunType: null, total: null, notMatched: null, waiting: null, target: null })
    expect(readingTarget({ paid: { groups: {} } })).toBeNull()
  })
})

describe('the health tiles', () => {
  it('are the four things the pipeline needs, with no Documents tile', () => {
    const tiles = healthTiles({ profile: { exists: true }, intelligence: { exists: false }, discovery: { jobCount: 5 }, scoring: { jobCount: 0 } })
    expect(tiles.map((t) => [t.id, t.ready])).toEqual([['profile', true], ['intelligence', false], ['list', true], ['scoring', false]])
  })
})
