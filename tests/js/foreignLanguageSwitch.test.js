// The "Hide ads not in my languages" switch (owner brief 2026-12-15): a viewing option over the Recommended window. It blocks nothing and changes no score.
// Rows are built in memory and go through the route's own `queryJobList`; nothing here touches data/.
import { describe, expect, it } from 'vitest'
import { queryJobList } from '../../src/modules/jobs/jobListQuery.js'
import { importJobsFromFile, jobMatchKey } from '../../src/modules/jobs/jobStorage.js'
import { rankingConfigOf } from '../../src/modules/jobs/rankingLayer.js'
import { LIST_MODAL_KEYS, LIST_OPTION_DEFAULTS, listOptionsForm, listOptionsPatch } from '../../src/modules/ai/gateClient.js'

const NOW = Date.parse('2026-12-14T12:00:00Z')
const iso = (ms) => new Date(NOW - ms).toISOString()
const ADS = ['a', 'b', 'c', 'd', 'e', 'f']
const stored = (marks) => ADS.map((id, i) => ({
  jobId: id, title: `Senior Product Manager ${id}`, company: `Co ${id}`, location: 'Remote', site: 'linkedin', provider: 'jobspy', jobUrl: `https://x.example/${id}`,
  description: 'ad text '.repeat(20), isRemote: true, matchScore: 70, matchLabel: 'Good', priority: 'P1', applyRecommendation: 'Maybe', blockedBy: [], dataStatus: 'ok',
  datePosted: iso(3600000), firstSeen: iso(3600000), llmFacts: { _fingerprint: id }, jobopsScore: 95 - i, jobopsCurrent: true, qualification: 'matched', matchPercent: 92, ...(marks[id] ?? {}),
}))
const serverRow = (id) => ({
  jobId: id, title: `Senior Product Manager ${id}`, company: `Co ${id}`, location: 'Remote', jobUrl: `https://x.example/${id}`, provider: 'jobspy', site: 'linkedin', isRemote: true,
  datePosted: iso(3600000), salary: null, expiresAt: null, firstSeen: iso(3600000), lastSeen: iso(1000), closedAt: null, absentSince: null, class: 'found', reason: 'found', reasonCode: null,
  from: 'ledger', copyGroup: null, matchScore: null,
})

function list({ marks = {}, hide = true, target = 3, states = {}, fitView = 'recommended' } = {}) {
  const rows = stored(marks)
  const jobStateDoc = { version: 1, jobs: Object.fromEntries(Object.entries(states).map(([id, status]) => [jobMatchKey(rows.find((r) => r.jobId === id)), { jobId: id, status, statusAt: iso(1000), keep: status === 'keep' }])) }
  return queryJobList({
    stored: importJobsFromFile({ meta: {}, jobs: rows }, null).jobs, server: ADS.map(serverRow), applications: { status: 'ready', store: { applications: {} }, settings: undefined },
    jobStateDoc, reference: NOW, mode: 'active', filters: { fitView }, classes: [], recent: false, sort: null, offset: 0, limit: 1000, withIds: true, withCounts: true,
    activeWindowDays: 14, minFitScore: 70,
    ranking: rankingConfigOf({ rankExcludeClosed: true, matchTarget: target, hideForeignLanguageAds: hide }),
  })
}
const FOREIGN = { adLanguage: 'de', adLanguageForeign: true }

describe('the language switch', () => {
  it('is on by default and saved with the other list options', () => {
    expect(LIST_OPTION_DEFAULTS.hideForeignLanguageAds).toBe(true)
    expect(LIST_MODAL_KEYS).toContain('hideForeignLanguageAds')
    expect(listOptionsPatch(listOptionsForm({ hideForeignLanguageAds: false })).hideForeignLanguageAds).toBe(false)
    expect(listOptionsPatch(listOptionsForm({})).hideForeignLanguageAds).toBe(true) // a Settings file from before the switch reads as on
    expect(rankingConfigOf({}).hideForeign).toBe(false) // Settings not read: nothing is hidden on a guess
  })

  it('removes a foreign-language ad BEFORE the window is formed: the next ad fills its place, and the count says how many it hid', () => {
    const on = list({ marks: { a: FOREIGN } })
    expect(on.ids).toEqual(['b', 'c', 'd'])
    expect(on.counts.fit.foreignHidden).toBe(1)
    const off = list({ marks: { a: FOREIGN }, hide: false })
    expect(off.ids).toEqual(['a', 'b', 'c'])
    expect(off.counts.fit.foreignHidden).toBeUndefined() // the count exists only while the switch is on
  })

  it('never hides an ad whose language is Unknown or unclear, or one in the profile\'s languages', () => {
    const marks = { a: { adLanguage: 'none', adLanguageForeign: false }, b: { adLanguage: 'en', adLanguageForeign: false }, c: {} }
    expect(list({ marks }).ids).toEqual(['a', 'b', 'c'])
  })

  it('leaves a Saved or Keep ad in Recommended; it takes no place of the window', () => {
    const answer = list({ marks: { a: FOREIGN, b: FOREIGN }, states: { a: 'saved' } })
    expect(answer.ids).toContain('a')
    expect(answer.ids).not.toContain('b')
    expect(answer.counts.fit.foreignHidden).toBe(1) // b only
  })

  it('does not touch All active or the fit of any ad', () => {
    const answer = list({ marks: { a: FOREIGN }, fitView: 'all' })
    expect(answer.ids).toHaveLength(6)
    expect(answer.rows.find((r) => r.jobId === 'a').jobopsScore).toBe(95)
  })
})
