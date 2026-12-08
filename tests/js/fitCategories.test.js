// P3 retired (owner decision 2026-12-01: job-ops replaces it): the P3 category decides no group, count or move to History any more; Job Details shows
// the job-ops score first and the P3 category only as a collapsed old value; the reading can still have its own service tier.
import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import * as allAds from '../../src/modules/jobs/allAds.js'
import FitAssessmentSection from '../../src/components/jobs/FitAssessmentSection.jsx'
import { fitBandCounts, listGroupOf } from '../../src/modules/jobs/fitTier.js'
import { settingsFromForm, formFromSettings, withFeatureTier } from '../../src/modules/ai/gateClient.js'

const NOW = Date.parse('2026-11-30T12:00:00.000Z')
const READY = { status: 'ready', store: { applications: {} } }
const local = (jobId, extra = {}) => ({ jobId, title: `Ad ${jobId}`, company: 'Acme', location: 'Remote', jobUrl: `https://x.example/${jobId}`, status: 'new', ...extra })
const route = (jobId) => ({ jobId, title: `Ad ${jobId}`, company: 'Acme', jobUrl: `https://x.example/${jobId}`, provider: 'jobspy', firstSeen: new Date(NOW - 86400000).toISOString(),
  lastSeen: new Date(NOW - 3600000).toISOString(), closedAt: null, absentSince: null, class: 'found', reason: 'r', reasonCode: null, from: 'ledger', copyGroup: null, matchScore: null })
const compose = (stored) => allAds.composeJobList({ stored, server: stored.map((r) => route(r.jobId)), applications: READY, reference: NOW, activeWindowDays: 14 })
const ids = (rows) => rows.map((r) => r.jobId).sort()

describe('the P3 category decides nothing', () => {
  it('no group and no count comes from it', () => {
    expect(listGroupOf(local('a', { fitCategory: 'Excellent', matchScore: 40, matchLabel: 'x' }))).toBe('weak')
    expect(listGroupOf(local('b', { fitCategory: 'Irrelevant', matchScore: 80, matchLabel: 'x' }))).toBe('strong')
    const counts = fitBandCounts([local('a', { fitCategory: 'Excellent' }), local('b', { fitCategory: 'Irrelevant', jobopsScore: 90 })], 70)
    expect(counts).toEqual({ recommended: 1, belowMin: 0, notScored: 1, blocked: 0, excludedClosed: 0, scored: 1 })
  })
})

describe('an Irrelevant P3 category no longer moves an ad to History', () => {
  it('the ad stays in Active, with no History state', () => {
    const { active, all } = compose([local('irr', { fitCategory: 'Irrelevant' }), local('ok', { fitCategory: 'Strong' })])
    expect(ids(active)).toEqual(['irr', 'ok'])
    expect(all.find((r) => r.jobId === 'irr').historyState ?? null).toBeNull()
  })
})

describe('Job Details: the job-ops score, and P3 as a collapsed old value', () => {
  it('shows the score and the model\'s reason first, and the P3 category inside a closed details block', () => {
    const html = renderToStaticMarkup(createElement(FitAssessmentSection, { job: {
      jobopsScore: 82, jobopsCurrent: true, jobopsReason: 'Strong PM match.', fitCategory: 'Possible', fitReason: 'weak_overlap', fitQuotes: ['Own the product roadmap'] } }))
    expect(html.indexOf('82')).toBeLessThan(html.indexOf('Possible'))
    expect(html).toContain('Strong PM match.')
    expect(html).toMatch(/<details[^>]*>(?![^]*open)/)
    expect(html).toContain('Old P3 assessment (retired): Possible')
    expect(html).toContain('List position')
  })

  it('an ad without any answer says it is not scored, and where it sits', () => {
    const html = renderToStaticMarkup(createElement(FitAssessmentSection, { job: { matchScore: 80 } }))
    expect(html).toContain('Not scored yet')
    expect(html).not.toContain('Old P3 assessment')
    expect(html).toContain('List position')
  })
})

describe('the reading service tier in Settings', () => {
  it('sets or clears the reading tier and keeps any other feature tier', () => {
    expect(withFeatureTier({ 'fit3-classify': 'flex' }, 'enrichment', 'flex')).toEqual({ 'fit3-classify': 'flex', enrichment: 'flex' })
    expect(withFeatureTier({ enrichment: 'flex' }, 'enrichment', '')).toEqual({ enrichment: null })
    const form = formFromSettings({ featureServiceTiers: { enrichment: 'flex' }, claudeCodeSubscription: {} })
    expect(form.readingServiceTier).toBe('flex')
    expect(settingsFromForm({ ...form, readingServiceTier: 'standard', subscriptionFeatures: ['jobAnalysis'] }).featureServiceTiers).toEqual({ enrichment: 'standard', 'fit3-classify': null, 'evidence-matcher': null, qualification: null }) // null removes a step's own tier
  })
})
