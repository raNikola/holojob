// Characterization of "Applied" (TD-02 step 3, owner brief 2026-12-16): the three rules as they behave TODAY, through composeJobList and through the Jobs list answer the
// server builds from the same module (queryJobList; the server route calls it, `scripts/job-list.js`). It pins what is, not what should be: a case marked OPEN is a
// combination of the rules no owner decision covers; it is recorded here so the answer to it is a decision, not an accident.
//   Rule 1 (store): the application store holds a non-voided application for the ad (`appliedJobIds`). A voided one protects and hides nothing (owner decision 2026-12-11).
//   Rule 2 (legacy status): the stored row's status is `applied_manually` (a browser mark from before the tracker).
//   Rule 3 (History): Applied ads are not in Active and are in History (owner decision 2026-12-09), unless `withApplied`.
import { describe, expect, it } from 'vitest'
import { composeJobList } from '../../src/modules/jobs/allAds.js'
import { queryJobList } from '../../src/modules/jobs/jobListQuery.js'

const NOW = Date.parse('2026-11-20T12:00:00Z')
const row = (jobId, extra = {}) => ({ jobId, title: `Ad ${jobId}`, company: 'Acme', location: 'Remote', jobUrl: `https://x.example/${jobId}`, provider: 'jobspy', status: 'new', ...extra })
const route = (jobId) => ({ jobId, title: `Ad ${jobId}`, company: 'Acme', location: 'Remote', jobUrl: `https://x.example/${jobId}`, provider: 'jobspy', site: 'linkedin', class: 'found', firstSeen: new Date(NOW - 864e5).toISOString(), lastSeen: new Date(NOW).toISOString(), datePosted: new Date(NOW - 864e5).toISOString() })
const application = (jobId, { voided = false } = {}) => ({
  id: `app-${jobId}`, posting: { jobId }, attempt: { appliedDate: '2026-11-10' },
  events: voided ? [{ id: 'e1', seq: 1, type: 'application_voided', date: '2026-11-11', data: {} }] : [],
})
const store = (...apps) => ({ status: 'ready', store: { applications: Object.fromEntries(apps.map((a) => [a.id, a])) } })
const base = { reference: NOW, activeWindowDays: 14 }

// case id -> the stored rows and the application store it is built from
const CASES = {
  none: { stored: [row('x')], apps: [] },
  'store, not voided': { stored: [row('x')], apps: [application('x')] },
  'legacy status only': { stored: [row('x', { status: 'applied_manually' })], apps: [] },
  'store, voided': { stored: [row('x')], apps: [application('x', { voided: true })] },
  'legacy status and a voided application (OPEN)': { stored: [row('x', { status: 'applied_manually' })], apps: [application('x', { voided: true })] },
  'legacy status and a live application': { stored: [row('x', { status: 'applied_manually' })], apps: [application('x')] },
  'application only, no stored row': { stored: [], apps: [application('x')] },
}
const compose = (c, extra = {}) => composeJobList({ ...base, stored: c.stored, server: [route('x')], applications: store(...c.apps), ...extra })
const ask = (c, mode, extra = {}) => queryJobList({ ...base, stored: c.stored, server: [route('x')], applications: store(...c.apps), mode, filters: {}, offset: 0, limit: 50, ...extra })
const ids = (rows) => rows.map((r) => r.jobId)

// [in Active, in History, protected (never archived / expired)]
const EXPECTED = {
  none: [true, true, false],
  'store, not voided': [false, true, true],
  'legacy status only': [false, true, true],
  'store, voided': [true, true, false],
  'legacy status and a voided application (OPEN)': [false, true, true],
  'legacy status and a live application': [false, true, true],
  'application only, no stored row': [false, true, true],
}

describe('Applied: what the rules do today', () => {
  it.each(Object.keys(CASES))('%s', (name) => {
    const c = CASES[name]
    const [inActive, inHistory, protectedAd] = EXPECTED[name]
    const composed = compose(c)
    expect(ids(composed.active).includes('x'), 'composeJobList active').toBe(inActive)
    expect(ids(composed.all).includes('x'), 'composeJobList all').toBe(inHistory)
    expect(composed.all.find((r) => r.jobId === 'x')?.protectedAd === true, 'protected').toBe(protectedAd)
    // the Jobs list the server builds says the same
    expect(ids(ask(c, 'active').rows).includes('x'), 'list active').toBe(inActive)
    expect(ids(ask(c, 'all').rows).includes('x'), 'list history').toBe(inHistory)
  })

  it('the paid steps read the list with the applied ads (withApplied): every case is in it', () => {
    for (const name of Object.keys(CASES)) expect(ids(compose(CASES[name], { withApplied: true }).active), name).toContain('x')
  })

  it('History shows an applied ad as Applied, whichever rule made it so', () => {
    for (const name of ['store, not voided', 'legacy status only', 'application only, no stored row']) {
      const found = ask(CASES[name], 'all').rows.find((r) => r.jobId === 'x')
      expect(found.status, name).toBe('applied_manually')
    }
  })
})
