// One posting is one row, and the owner's work on a copy is never hidden (owner decision 2026-12-05).
import { describe, expect, it } from 'vitest'
import { composeJobList } from '../../src/modules/jobs/allAds.js'

const NOW = '2026-12-05T12:00:00Z'
const row = (jobId, location, copyGroup, extra = {}) => ({ jobId, title: 'PM', company: 'Acme', location, copyGroup, class: 'found', lastSeen: NOW, jobUrl: `https://x.example/${jobId}`, ...extra })
const compose = (server, jobStateDoc = null) => composeJobList({ server, jobStateDoc, applications: { status: 'ready', store: { applications: {} } }, reference: NOW, activeWindowDays: 14 })

describe('copies of one posting', () => {
  it('are one row that still names the other places', () => {
    const { active, all } = compose([row('a', 'Belgrade', 'tx:1'), row('b', 'Nis', 'tx:1')])
    expect(active).toHaveLength(1)
    expect(active[0].otherCopies.map((c) => c.location)).toEqual([active[0].jobId === 'a' ? 'Nis' : 'Belgrade'])
    expect(all).toHaveLength(2)
  })

  it('keep the copy that carries Keep or Saved', () => {
    for (const entry of [{ keep: true, status: 'new' }, { status: 'saved' }]) {
      const { active } = compose([row('a', 'Belgrade', 'tx:1', { lastSeen: '2026-12-04T12:00:00Z' }), row('b', 'Nis', 'tx:1')], { jobs: { 'url:https://x.example/a': entry, 'https://x.example/a': entry, a: entry } })
      expect(active.map((r) => r.jobId)).toContain('a')
    }
  })

  it('are never made from different postings with the same title and company', () => {
    expect(compose([row('a', 'Manchester', 'tx:1'), row('b', 'Chicago', 'tx:2')]).active).toHaveLength(2)
  })
})
