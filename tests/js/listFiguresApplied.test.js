// Applied ads are in no Active figure (owner decision 2026-12-09): the Active total, the status counts and the band counts, and the History list still holds them.
import { describe, expect, it } from 'vitest'
import { queryJobList } from '../../src/modules/jobs/jobListQuery.js'

const stored = (jobId, extra = {}) => ({ jobId, title: `Ad ${jobId}`, company: 'Acme', location: 'Remote', jobUrl: `https://x.example/${jobId}`, provider: 'jobspy', status: 'new', ...extra })
const routeRow = (jobId) => ({ jobId, title: `Ad ${jobId}`, company: 'Acme', location: 'Remote', jobUrl: `https://x.example/${jobId}`, provider: 'jobspy', site: 'linkedin', class: 'found', firstSeen: '2026-11-19T00:00:00Z', lastSeen: '2026-11-19T00:00:00Z' })

describe('Applied ads and the Jobs figures', () => {
  const input = {
    stored: [stored('a'), stored('b', { status: 'applied_manually' }), stored('c', { status: 'saved' })],
    server: ['a', 'b', 'c'].map(routeRow),
    applications: { status: 'ready', store: { applications: {} } },
    reference: Date.parse('2026-11-20T12:00:00Z'), filters: {}, offset: 0, limit: 50, activeWindowDays: 14,
  }

  it('Active: the total, the statuses and the page leave the applied ad out; Saved stays', () => {
    const active = queryJobList({ ...input, mode: 'active' })
    expect(active.rows.map((r) => r.jobId).sort()).toEqual(['a', 'c'])
    expect(active.counts.figures.active.total).toBe(2)
    expect(active.counts.stats.total).toBe(2)
    expect(active.counts.stats.applied_manually).toBe(0)
    expect(active.counts.stats.saved).toBe(1)
  })

  it('History lists it, as Applied', () => {
    const history = queryJobList({ ...input, mode: 'all' })
    expect(history.rows.map((r) => r.jobId).sort()).toEqual(['a', 'b', 'c'])
    expect(history.rows.find((r) => r.jobId === 'b').status).toBe('applied_manually')
  })

  it('the paid steps read the list with the applied ads (withApplied), so they still go first there', () => {
    expect(queryJobList({ ...input, mode: 'active', withApplied: true }).counts.figures.active.total).toBe(3)
  })
})
