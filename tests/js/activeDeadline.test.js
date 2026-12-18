// A deadline that has not passed keeps an ad in Active although the latest searches did not see it (owner decision 2026-12-18); every other exit stays. The cases are shared with
// the Python mirror of the rule (tests/python/test_active_deadline.py), so the two cannot drift.
import fs from 'node:fs'
import { describe, expect, it } from 'vitest'
import { composeJobList } from '../../src/modules/jobs/allAds.js'

const { now, windowDays, ads } = JSON.parse(fs.readFileSync(new URL('../fixtures/active-deadline.json', import.meta.url), 'utf-8'))
const at = (days) => new Date(Date.parse(now) + days * 24 * 60 * 60 * 1000).toISOString()
const server = ads.map((ad) => ({
  jobId: ad.id, class: ad.class, title: ad.id, company: 'Acme', jobUrl: `https://x.example/${ad.id}`, provider: ad.provider ?? 'jobspy', copyGroup: ad.copyGroup ?? null,
  firstSeen: at(-(ad.firstSeenDaysAgo ?? ad.seenDaysAgo)), lastSeen: at(-ad.seenDaysAgo), expiresAt: ad.deadlineInDays === null ? null : at(ad.deadlineInDays),
}))
const applications = { status: 'ready', store: { applications: Object.fromEntries(ads.filter((ad) => ad.applied).map((ad) => [ad.id, { id: ad.id, posting: { jobId: ad.id } }])) } }
const { active } = composeJobList({ server, applications, reference: now, activeWindowDays: windowDays })
const shown = new Set(active.map((row) => row.jobId))

describe('Active and deadlines', () => {
  it.each(ads)('$id', (ad) => {
    expect(shown.has(ad.id)).toBe(ad.active)
  })
})
