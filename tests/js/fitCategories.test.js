// The fit assessment's five categories in the Jobs list (owner decision 2026-11-30): the category decides the group, Irrelevant leaves Active for
// History unless the ad is protected, Job Details shows the category, reason, rule and quotes, and the reading can have its own service tier.
import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import * as allAds from '../../src/modules/jobs/allAds.js'
import FitAssessmentSection from '../../src/components/jobs/FitAssessmentSection.jsx'
import { TIER_EXCELLENT, TIER_IRRELEVANT, TIERS, listGroupOf, tierCounts, tierOf } from '../../src/modules/jobs/fitTier.js'
import { settingsFromForm, formFromSettings, withFeatureTier } from '../../src/modules/ai/gateClient.js'

const NOW = Date.parse('2026-11-30T12:00:00.000Z')
const READY = { status: 'ready', store: { applications: {} } }
const local = (jobId, extra = {}) => ({ jobId, title: `Ad ${jobId}`, company: 'Acme', location: 'Remote', jobUrl: `https://x.example/${jobId}`, status: 'new', ...extra })
const route = (jobId) => ({ jobId, title: `Ad ${jobId}`, company: 'Acme', jobUrl: `https://x.example/${jobId}`, provider: 'jobspy', firstSeen: new Date(NOW - 86400000).toISOString(),
  lastSeen: new Date(NOW - 3600000).toISOString(), closedAt: null, absentSince: null, class: 'found', reason: 'r', reasonCode: null, from: 'ledger', copyGroup: null, matchScore: null })
const compose = (stored) => allAds.composeJobList({ stored, server: stored.map((r) => route(r.jobId)), applications: READY, reference: NOW, activeWindowDays: 14 })
const ids = (rows) => rows.map((r) => r.jobId).sort()

describe('five categories', () => {
  it('the category decides the group, best first, with Not read for an ad without an answer', () => {
    expect(TIERS.map((t) => t.label)).toEqual(['Excellent fit', 'Strong fit', 'Possible fit', 'Weak fit', 'Irrelevant'])
    expect(tierOf(local('a', { fitCategory: 'Excellent', matchScore: 10 }))).toBe(TIER_EXCELLENT)
    expect(listGroupOf(local('b', { fitCategory: 'Weak', matchScore: 95 }))).toBe('weak')
    expect(listGroupOf(local('c', { matchScore: 95 }))).toBe('notRead')
    expect(tierCounts([local('a', { fitCategory: 'Excellent' }), local('b', { fitCategory: 'Strong' }), local('c', { fitCategory: 'Irrelevant' })]))
      .toEqual({ excellent: 1, strong: 1, possible: 0, weak: 0, irrelevant: 1 })
  })
})

describe('Irrelevant leaves Active for History', () => {
  it('an Irrelevant ad is in All with its History reason and not in Active', () => {
    const { active, all } = compose([local('irr', { fitCategory: 'Irrelevant' }), local('ok', { fitCategory: 'Strong' })])
    expect(ids(active)).toEqual(['ok'])
    const row = all.find((r) => r.jobId === 'irr')
    expect(row.historyState).toBe('irrelevant')
    expect(row.historyReason).toContain('different career track')
    expect(allAds.classLabel(row)).toBe('Irrelevant')
  })

  it.each([['Saved', { status: 'saved' }], ['Keep', { keptByUser: true }], ['applied by hand', { status: 'applied_manually' }]])(
    'a protected Irrelevant ad (%s) stays in Active, in the Irrelevant group', (_name, work) => {
      const { active } = compose([local('p', { fitCategory: 'Irrelevant', ...work })])
      expect(ids(active)).toEqual(['p'])
      expect(listGroupOf(active[0])).toBe(TIER_IRRELEVANT)
    })

  it('a hand-entered job is never moved', () => {
    const stored = [local('manual-1', { fitCategory: 'Irrelevant', manualEntry: true })]
    expect(ids(allAds.composeJobList({ stored, server: [], applications: READY, reference: NOW, activeWindowDays: 14 }).active)).toEqual(['manual-1'])
  })
})

describe('Job Details: the fit assessment', () => {
  it('shows the category, the reason, the rule and the quotes, and where the ad sits in the list', () => {
    const html = renderToStaticMarkup(createElement(FitAssessmentSection, { job: {
      fitCategory: 'Possible', fitReason: 'weak_overlap', fitRule: null, fitQuotes: ['Own the product roadmap'], fitCurrent: false } }))
    expect(html).toContain('Possible')
    expect(html).toContain('Weak overlap')
    expect(html).toContain('Own the product roadmap')
    expect(html).toContain('Stale')
    expect(html).toContain('List position')
  })

  it('names the Weak rule that fired', () => {
    const html = renderToStaticMarkup(createElement(FitAssessmentSection, { job: { fitCategory: 'Weak', fitRule: 'W5 conflict with professional interests', fitQuotes: [] } }))
    expect(html).toContain('W5 conflict with professional interests')
  })

  it('shows no category for an ad without an answer, only where it sits in the list', () => {
    const html = renderToStaticMarkup(createElement(FitAssessmentSection, { job: { matchScore: 80 } }))
    expect(html).not.toContain('Rule:')
    expect(html).toContain('List position')
  })
})

describe('the reading service tier in Settings', () => {
  it('sets or clears the reading tier and keeps any other feature tier', () => {
    expect(withFeatureTier({ 'fit3-classify': 'flex' }, 'enrichment', 'flex')).toEqual({ 'fit3-classify': 'flex', enrichment: 'flex' })
    expect(withFeatureTier({ enrichment: 'flex' }, 'enrichment', '')).toEqual({ enrichment: null })
    const form = formFromSettings({ featureServiceTiers: { enrichment: 'flex' }, claudeCodeSubscription: {} })
    expect(form.readingServiceTier).toBe('flex')
    expect(settingsFromForm({ ...form, readingServiceTier: 'standard', subscriptionFeatures: ['jobAnalysis'] }).featureServiceTiers).toEqual({ enrichment: 'standard' })
  })
})
