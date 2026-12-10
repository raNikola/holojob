// Owner decision 2026-12-01: a list row shows only the tags that change a decision; the rest live on Job Details. The list options moved to the Jobs page
// but stay in the one Settings file, so a Settings save must never write them (it would overwrite what the Jobs page saved).
import { describe, expect, it } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import AuthorizationBadge from '../../src/components/jobs/AuthorizationBadge.jsx'
import { eligibilityBadges, rowBadgesOf } from '../../src/modules/jobs/workAuthorization.js'
import { historyBadges } from '../../src/modules/jobs/jobHistory.js'
import { repostBadge } from '../../src/modules/jobs/adDerived.js'
import { classBadges } from '../../src/modules/jobs/jobListView.js'
import { LIST_MODAL_KEYS, LIST_OPTION_KEYS, LIST_ORDER_KEYS, listOptionsForm, listOptionsPatch, listOrderForm, listOrderPatch, settingsFromForm, formFromSettings } from '../../src/modules/ai/gateClient.js'

const labels = (badges) => badges.map((b) => b.label)
const html = (props) => renderToStaticMarkup(React.createElement(AuthorizationBadge, props))

describe('row tags', () => {
  const row = {
    blockedBy: [{ text: 'needs German' }],
    languageState: { unconfirmed: [{ language: 'German' }] },
    eligibility: { state: 'unknown', reason: 'not said' },
    readStatus: 'insufficient_evidence',
    workAuthorization: { status: 'ok', location: { flag: 'Verify location', reason: 'where?' } },
  }

  it('the row keeps Blocked and drops the ones that change no decision; Job Details keeps every one, with its reason', () => {
    const all = labels(eligibilityBadges(row))
    expect(all).toEqual(expect.arrayContaining(['Blocked', 'Language unconfirmed', 'Unconfirmed', 'Insufficient evidence', 'Verify location']))
    expect(labels(rowBadgesOf(eligibilityBadges(row)))).toEqual(['Blocked'])
    expect(html({ job: row })).not.toContain('Unconfirmed')
    const detail = html({ job: row, detail: true })
    for (const label of ['Blocked', 'Language unconfirmed', 'Unconfirmed', 'Insufficient evidence', 'Verify location']) expect(detail).toContain(label)
    expect(detail).toContain('where?')
  })

  it('decision-changing eligibility tags stay on the row', () => {
    for (const state of ['authorized', 'sponsorship_offered', 'sponsorship_refused']) expect(rowBadgesOf(eligibilityBadges({ eligibility: { state } }))).toHaveLength(1)
    expect(labels(rowBadgesOf(eligibilityBadges({ workAuthorization: { status: 'outside_allowed' } })))).toEqual(['Outside your places'])
  })

  it('Stale, Not in latest search and Reposted are detail-only; Closed and Just found stay', () => {
    expect(rowBadgesOf(historyBadges({ isStale: true }))).toEqual([])
    expect(rowBadgesOf(historyBadges({ isAbsent: true }))).toEqual([])
    expect(rowBadgesOf([repostBadge({ repostCount: 2 })])).toEqual([])
    expect(labels(rowBadgesOf(historyBadges({ isClosed: true })))).toEqual(['Closed'])
    expect(labels(rowBadgesOf(historyBadges({ isNew: true })))).toEqual(['Just found'])
    expect(labels(historyBadges({ isStale: true }))).toEqual(['Stale']) // the data is unchanged
  })

  it('the History class labels follow the same rule', () => {
    expect(rowBadgesOf(classBadges({ class: 'absent' }))).toEqual([])
    expect(rowBadgesOf(classBadges({ class: 'stale' }))).toEqual([])
    expect(labels(rowBadgesOf(classBadges({ class: 'closed' })))).toEqual(['Closed'])
  })
})

describe('list options and the Settings form', () => {
  const stored = { currency: 'USD', timezone: 'UTC', minFitScore: 55, recommendedPercentile: 20, rankExcludeClosed: false, rankWeightAdAge: 2, rankWeightReposts: 0, rankWeightAuthUnconfirmed: 1, rankWeightModeNotStated: 0 }

  it('a Settings save carries no list option, so it cannot overwrite the ones the Jobs page saved', () => {
    const sent = settingsFromForm(formFromSettings({ ...stored, featureServiceTiers: {}, automation: {}, claudeCodeSubscription: { features: ['jobAnalysis'] } }))
    for (const key of LIST_OPTION_KEYS) expect(Object.hasOwn(sent, key)).toBe(false)
  })

  it('the Jobs page modal saves only its own options and the Settings section only the four adjustments; an empty percentile is off and an empty number is refused by the server, never saved as something else', () => {
    const patch = listOptionsPatch(listOptionsForm(stored))
    expect(Object.keys(patch).sort()).toEqual([...LIST_MODAL_KEYS].sort())
    expect(patch).toMatchObject({ minFitScore: 55, recommendedPercentile: 20, rankExcludeClosed: false })
    expect(listOptionsPatch({ ...listOptionsForm(stored), recommendedPercentile: '' }).recommendedPercentile).toBeNull()
    expect(Number.isNaN(listOptionsPatch({ ...listOptionsForm(stored), minFitScore: '' }).minFitScore)).toBe(true)
    const order = listOrderPatch(listOrderForm(stored))
    expect(Object.keys(order).sort()).toEqual([...LIST_ORDER_KEYS].sort())
    expect(order).toMatchObject({ rankWeightAdAge: 2, rankWeightReposts: 0, rankWeightAuthUnconfirmed: 1, rankWeightModeNotStated: 0 })
    expect(Number.isNaN(listOrderPatch({ ...listOrderForm(stored), rankWeightAdAge: '' }).rankWeightAdAge)).toBe(true)
    expect([...LIST_MODAL_KEYS, ...LIST_ORDER_KEYS].sort()).toEqual([...LIST_OPTION_KEYS].sort())
  })
})
