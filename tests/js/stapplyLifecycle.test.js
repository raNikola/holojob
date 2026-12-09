// Stapply ads leave Active by age from the first sighting (owner decision 2026-12-03): the source returns an ad once, so no later run
// says anything about it. Saved, applied and kept ads stay.
import { describe, expect, it } from 'vitest'
import { composeJobList } from '../../src/modules/jobs/allAds.js'

const NOW = Date.parse('2026-12-20T12:00:00.000Z')
const DAY = 24 * 60 * 60 * 1000
const ago = (days) => new Date(NOW - days * DAY).toISOString()
const url = (id) => `https://s.example/${id}`
const stapply = (jobId, days, cls = 'held') => ({ jobId, provider: 'stapply', class: cls, firstSeen: ago(days), lastSeen: ago(days), title: jobId, company: `Co ${jobId}`, jobUrl: url(jobId) })
const local = (jobId, extra) => ({ jobId, title: jobId, company: `Co ${jobId}`, jobUrl: url(jobId), status: 'new', ...extra })
const compose = ({ server, stored = [], applications = {} }) => composeJobList({ stored, server, applications: { status: 'ready', store: { applications } }, reference: NOW, activeWindowDays: 14 })
const ids = (rows) => rows.map((row) => row.jobId).sort()

describe('Stapply lifecycle', () => {
  it('archives an old ad in every class and keeps a recent one', () => {
    const { active, all } = compose({ server: [stapply('held', 15), stapply('found', 15, 'found'), stapply('absent', 15, 'absent'), stapply('recent', 13)] })
    expect(ids(active)).toEqual(['recent'])
    expect(all.filter((row) => row.historyState === 'archived')).toHaveLength(3)
  })

  it('never archives a Saved, applied or kept ad; Saved and kept stay in Active, an applied one is in History as Applied (owner decision 2026-12-09)', () => {
    const stored = [local('saved', { status: 'saved' }), local('byhand', { status: 'applied_manually' }), local('kept', { keptByUser: true }), local('tracked', {})]
    const server = ['saved', 'byhand', 'kept', 'tracked'].map((id) => stapply(id, 40))
    const { active, all } = compose({ server, stored, applications: { a1: { posting: { jobId: 'tracked' } } } })
    expect(ids(active)).toEqual(['kept', 'saved'])
    expect(all.filter((row) => row.historyState === 'archived')).toHaveLength(0)
    expect(ids(all).sort()).toEqual(['byhand', 'kept', 'saved', 'tracked'])
  })
})
