import { describe, expect, it } from 'vitest'
import { buildRunReport, markdownTable, runReportFileName } from '../../src/modules/activity/runReport.js'

const searches = Array.from({ length: 60 }, (_, i) => ({
  term: `term${i}`, location: `place${i}`, kind: i % 10 === 9 ? 'split' : 'base', state: i % 7 === 0 ? 'capped' : 'complete', read: i, kept: 1, new: 0,
  windowHours: 12, windowBasis: 'since_last', picked: i % 10 === 9 ? 'most ads left' : null, splitBy: i === 0 ? 'time' : null, pieces: i === 0 ? 3 : null, piecesSkipped: i === 0 ? 1 : 0,
  retried: i === 1, roundCount: i === 2,
}))

const fullRun = () => ({
  runId: 'abc123', status: 'waiting', trigger: 'manual', inferred: false, startedAt: '2026-12-09T14:30:00.000Z', finishedAt: '2026-12-09T14:50:00.000Z', durationSeconds: 1200,
  steps: [{ name: 'discovery', status: 'ok', exitCode: 0 }, { name: 'scoring', status: 'ok', exitCode: 0 }],
  classification: null, cancel: null, incompleteCommit: false, staging: { ok: true },
  paid: {
    limits: { usd: 1, ads: 50 }, spentUsd: 0.4321, ads: 20, waiting: 14,
    groups: { new: { classification: { done: 3, failed: 0, waiting: 0, stopped: null }, reading: { done: 3, failed: 0, waiting: 0, stopped: null } }, all: { engine: { done: 0, failed: 0, waiting: null, stopped: 'engine_not_allowed' } } },
  },
  protectedAds: { left: [{ jobId: 'j1', title: 'Product Manager', company: 'Acme', items: [{ step: 'reading', reason: 'no_text' }] }], more: 0, expected: { closed: 2 } },
  counts: { returned: 1001, filteredOut: 427, collected: 574, saved: 455, new: 3, refreshed: 452 },
  import: { kind: 'complete', saved: 455, new: 3, refreshed: 452, duplicatesRemoved: 5, crosspostsMerged: 1, rejected: 0, ledger: { closed: 1, absent: 2, reopened: 0 }, held: null },
  sources: [
    {
      name: 'jobspy', status: 'ok', returned: 1001, filteredOut: 427, collected: 574, new: 77, error: null, skipReason: null, boardsFailed: [], startedAt: '2026-12-09T14:31:00.000Z', durationSeconds: 150,
      filterReasons: { title_not_matched: 400, location_not_matched: 22, country_not_matched: 3, not_listed: 1 },
      proof: { state: 'proven', codes: [], boards: [] }, searches, searchStates: { complete: 50, capped: 10, base: 54, narrower: 6 },
      harvested: { boards: 8, failed: 1, read: 120, kept: 4 }, watched: null, engine: null,
    },
    {
      name: 'greenhouse', status: 'partial', returned: 9, filteredOut: 5, collected: 4, new: 1, error: 'HTTPError 503', skipReason: null, boardsFailed: ['broken'], startedAt: null, durationSeconds: null,
      filterReasons: { title_not_matched: 5 },
      proof: { state: 'not_proven', codes: [], boards: [{ board: 'beta', state: 'not_proven', codes: [], detail: 'the answer reports 9 postings and 8 were read' }] },
    },
    { name: 'joberty', status: 'skipped', returned: 0, filteredOut: 0, collected: 0, new: 0, error: null, skipReason: "Joberty lists no ads for 'Germany'", boardsFailed: [], filterReasons: {}, proof: null },
  ],
  issuesCount: 13,
  issues: Array.from({ length: 13 }, (_, i) => ({ level: i === 0 ? 'error' : 'warning', source: i === 0 ? 'greenhouse' : null, message: `problem number ${i + 1}` })),
})

describe('buildRunReport', () => {
  it('holds every section of a full run, in order', () => {
    const text = buildRunReport(fullRun())
    const order = ['# Holojob run abc123', '- Started:', '- Status:', '- Duration: 20 min 0 s', '## Limits and spend', 'Run limit: $1.00', '## Steps', '## Numbers', 'Saved 455',
      '## Sources', 'greenhouse', "Joberty lists no ads for 'Germany'", '0 of 1 boards proven', '## LinkedIn searches', 'Harvested boards', '## Applied, Saved and Keep ads', 'Product Manager', '## Effect', 'Ledger effect:', 'Staging:', '## Issues']
    let at = -1
    for (const part of order) {
      const next = text.indexOf(part, at + 1)
      expect(next, part).toBeGreaterThan(at)
      at = next
    }
    expect(text).toContain("Title didn't match: 400")
    expect(text).toContain('Engine fill: 0 filled')
    expect(text).toContain('beta: ')
    expect(text).toContain('the answer reports 9 postings and 8 were read')
  })

  it('does not drop the 13th issue or any search row', () => {
    const text = buildRunReport(fullRun())
    expect(text).toContain('13. Warning: problem number 13')
    expect(text).not.toContain('are held in the run history')
    for (let i = 0; i < 60; i++) expect(text, `row ${i}`).toContain(`term${i} @ place${i}`)
  })

  it('says so when the history holds fewer issues than the run had', () => {
    const run = { ...fullRun(), issuesCount: 150 }
    expect(buildRunReport(run)).toContain('Only the first 13 of 150 issues')
  })

  it('is a readable report for a run with no sources, no steps and no paid block', () => {
    const run = { runId: 'x1', status: 'failed', trigger: 'pipeline', startedAt: null, durationSeconds: null, steps: [], sources: [], counts: {}, import: null, paid: null, classification: null, cancel: null, protectedAds: null, staging: { ok: null }, issues: [], issuesCount: 0 }
    const text = buildRunReport(run)
    expect(text).toContain('No source is recorded for this run.')
    expect(text).toContain('No errors or warnings.')
    expect(text).not.toContain('## Limits and spend')
    expect(text).not.toContain('undefined')
  })

  it('keeps table rows one line each, whatever the cell holds', () => {
    const table = markdownTable(['A', 'B'], [['x|y', 'line\nbreak'], ['longer cell', 'z']])
    const lines = table.split('\n')
    expect(lines).toHaveLength(4)
    expect(new Set(lines.map((line) => line.length)).size).toBe(1)
  })
})

describe('runReportFileName', () => {
  it('is sortable by the run start', () => {
    expect(runReportFileName({ startedAt: '2026-12-09T14:30:00.000Z' })).toBe('holojob-run-20261209T143000Z.md')
    expect(runReportFileName({ startedAt: null, runId: 'a-b1' })).toBe('holojob-run-ab1.md')
  })
})
