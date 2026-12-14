// The Matching walk and Recommended are one rule (owner decision 2026-12-14): an ad Rejected, closed or expired takes no place in the window and the walk reads and
// counts none of them; Undo brings it back. The list side runs through `queryJobList` (the route's own function) over rows built in memory; the walk side takes the
// same marks (`windowExclusionOf`) in tests/python/test_window_parity.py. Nothing here touches data/.
import { describe, expect, it } from 'vitest'
import { queryJobList } from '../../src/modules/jobs/jobListQuery.js'
import { importJobsFromFile, jobMatchKey } from '../../src/modules/jobs/jobStorage.js'
import { windowExclusionOf } from '../../src/modules/jobs/recommendedWindow.js'

const NOW = Date.parse('2026-12-14T12:00:00Z')
const iso = (ms) => new Date(NOW - ms).toISOString()
const ADS = ['a', 'b', 'c', 'd', 'e', 'f']
const stored = ADS.map((id, i) => ({
  jobId: id, title: `Senior Product Manager ${id}`, company: `Co ${id}`, location: 'Remote', site: 'linkedin', provider: 'jobspy', jobUrl: `https://x.example/${id}`,
  description: 'ad text '.repeat(20), isRemote: true, matchScore: 70, matchLabel: 'Good', priority: 'P1', applyRecommendation: 'Maybe', blockedBy: [], dataStatus: 'ok',
  datePosted: iso(3600000), firstSeen: iso(3600000), llmFacts: { _fingerprint: id }, jobopsScore: 95 - i, jobopsCurrent: true, qualification: 'matched', matchPercent: 92,
}))
const serverRow = (id, extra = {}) => ({
  jobId: id, title: `Senior Product Manager ${id}`, company: `Co ${id}`, location: 'Remote', jobUrl: `https://x.example/${id}`, provider: 'jobspy', site: 'linkedin', isRemote: true,
  datePosted: iso(3600000), salary: null, expiresAt: null, firstSeen: iso(3600000), lastSeen: iso(1000), closedAt: null, absentSince: null, class: 'found', reason: 'found', reasonCode: null,
  from: 'ledger', copyGroup: null, matchScore: null, ...extra,
})

function list({ states = {}, server = {}, target = 3 } = {}) {
  const jobStateDoc = { version: 1, jobs: Object.fromEntries(Object.entries(states).map(([id, status]) => [jobMatchKey(stored.find((r) => r.jobId === id)), { jobId: id, status, statusAt: iso(1000), keep: false }])) }
  const answer = queryJobList({
    stored: importJobsFromFile({ meta: {}, jobs: stored }, null).jobs, server: ADS.map((id) => serverRow(id, server[id])), applications: { status: 'ready', store: { applications: {} }, settings: undefined },
    jobStateDoc, reference: NOW, mode: 'active', filters: { fitView: 'recommended' }, classes: [], recent: false, sort: null, offset: 0, limit: 1000, withIds: true, withCounts: true,
    activeWindowDays: 14, minFitScore: 70, ranking: { weights: { adAge: 0, reposts: 0, authUnconfirmed: 0, modeNotStated: 0 }, excludeClosed: true, percentile: null, matchTarget: target },
  })
  return answer
}

describe('the window and the walk leave out the same ads', () => {
  it('a Rejected, closed or expired ad takes no place: the next ad refills the window', () => {
    const base = list()
    expect(base.ids).toEqual(['a', 'b', 'c'])
    const out = list({ states: { a: 'rejected' }, server: { b: { class: 'closed' }, c: { expiresAt: iso(86400000) } } })
    expect(out.ids).toEqual(['d', 'e', 'f']) // the window is still the target's size, filled from below
  })

  it('every Active row the window leaves out for its state is named by windowExclusionOf, and no other', () => {
    const rows = list({ states: { a: 'rejected' }, server: { b: { class: 'closed' }, c: { expiresAt: iso(86400000) } } })
    const all = queryJobList({
      stored: importJobsFromFile({ meta: {}, jobs: stored }, null).jobs, server: ADS.map((id) => serverRow(id, id === 'b' ? { class: 'closed' } : id === 'c' ? { expiresAt: iso(86400000) } : {})),
      applications: { status: 'ready', store: { applications: {} }, settings: undefined },
      jobStateDoc: { version: 1, jobs: { [jobMatchKey(stored[0])]: { jobId: 'a', status: 'rejected', statusAt: iso(1000), keep: false } } }, reference: NOW, mode: 'all', filters: {}, classes: [],
      recent: false, sort: null, offset: 0, limit: 1000, activeWindowDays: 14, minFitScore: 70,
    })
    const marked = Object.fromEntries(all.rows.map((r) => [r.jobId, windowExclusionOf(r)]))
    expect(marked.a).toBe('rejected')
    expect(marked.b).toBe('closed')
    expect(marked.c).toBe('expired')
    expect(marked.d).toBeNull()
    expect(marked.e).toBeNull()
    expect(rows.ids.every((id) => marked[id] === null)).toBe(true)
  })

  it('Undo returns the ad to the normal process: it is in the window again', () => {
    expect(list({ states: { a: 'rejected' } }).ids).toEqual(['b', 'c', 'd'])
    expect(list({ states: { a: 'new' } }).ids).toEqual(['a', 'b', 'c'])
  })
})
