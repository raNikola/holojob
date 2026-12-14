import { describe, expect, it } from 'vitest'
import { paidSummary, rateLimitShare, recommendedNowText, statusLabel, statusSentence } from '../../src/modules/activity/runView.js'
import { AD_NOT_READ_LABEL, adNotReadLabel } from '../../src/modules/jobs/fitTier.js'
import { formFromSettings, settingsFromForm } from '../../src/modules/ai/gateClient.js'

const run = (extra = {}) => ({
  status: 'waiting', steps: [], counts: {}, classification: null, cancel: null,
  paid: {
    limits: { usd: 1, ads: 50 }, spentUsd: 0.4321, ads: 20, waiting: 14,
    groups: {
      new: { classification: { candidates: 3, done: 3, failed: 0, waiting: 0, stopped: null, spentUsd: 0.1, ads: 3 }, reading: { candidates: 3, done: 3, failed: 0, waiting: 0, stopped: null, spentUsd: 0.1, ads: 3 } },
      existing: { reading: { candidates: 4, done: 2, failed: 0, waiting: 2, stopped: 'run_ads', spentUsd: 0.2321, ads: 2 } },
      backlog: { classification: { candidates: 30, done: 15, failed: 1, waiting: 12, stopped: 'run_usd', spentUsd: 0.2, ads: 15 } },
      all: { engine: { candidates: 0, done: 0, failed: 0, waiting: null, stopped: 'engine_not_allowed', spentUsd: 0, ads: 0 } },
    },
  },
  ...extra,
})

describe('a run that stopped on a limit with ads left', () => {
  it('is not shown as plainly completed: the badge says how many ads wait', () => {
    expect(statusLabel('waiting', run())).toBe('Completed, 14 ads waiting')
    expect(statusLabel('waiting', run({ paid: { ...run().paid, waiting: 1 } }))).toBe('Completed, 1 ad waiting')
    expect(statusLabel('partial', run())).toBe('Partial')
    expect(statusSentence(run())).toMatch(/limit stopped some work/)
  })

  it('says which group waits, which limit stopped it and how many ads wait, in the order the passes ran', () => {
    const summary = paidSummary(run())
    expect(summary.headline).toBe('Run limit: $1.00 and 50 ads. Spent $0.4321 on 20 ads.')
    expect(summary.lines).toEqual([
      'New ads: Classification: 3 classified.',
      'New ads: Reading: 3 read.',
      'Existing Strong/Possible ads: Reading: 2 read. Stopped: the ads-per-run limit in Settings was reached, 2 ads waiting.',
      'Backlog: Classification: 15 classified, 1 failed (tried again next run). Stopped: the run spend limit in Settings was reached, 12 ads waiting.',
      'Engine fill: 0 filled. Stopped: engine fill not allowed in Settings.',
    ])
  })

  it('says "run limit not set in Settings" when there is no limit, and nothing for a run without paid steps', () => {
    expect(paidSummary(run({ paid: { limits: null, spentUsd: 0, ads: 0, waiting: 0, groups: {} } })).headline)
      .toMatch(/^Run limit not set in Settings: the paid steps spent nothing\./)
    expect(paidSummary({ status: 'ok' })).toBeNull()
  })
})

describe('the unread label', () => {
  it('shows on a row scored without the ad facts, and only there', () => {
    expect(adNotReadLabel({ aiEnrichment: 'missing' })).toBe(AD_NOT_READ_LABEL)
    expect(AD_NOT_READ_LABEL).toBe('Ad not read: sponsorship and language not checked')
    expect(adNotReadLabel({ matchScore: 80 })).toBeNull()
    expect(adNotReadLabel(null)).toBeNull()
  })
})

describe('the run limit fields of Settings', () => {
  const settings = { currency: 'USD', dailyLimit: 1, monthlyLimit: 5, maxCallsDaily: null, maxCallsMonthly: null, estimatedOutputTokens: 1000, timezone: 'UTC', automation: { enabled: false },
    claudeCodeSubscription: { enabled: false, maxCallsDaily: 5, features: ['jobAnalysis'] } }

  it('are empty (not set) by default and never get a number from the code', () => {
    const form = formFromSettings(settings)
    expect([form.runLimitUsd, form.runLimitAds, form.allowEngineFill]).toEqual(['', '', false])
    const sent = settingsFromForm(form)
    expect([sent.runLimitUsd, sent.runLimitAds, sent.allowEngineFill]).toEqual([null, null, false])
  })

  it('round-trip a value the owner typed', () => {
    const form = { ...formFromSettings({ ...settings, runLimitUsd: 0.5, runLimitAds: 40, allowEngineFill: true }) }
    const sent = settingsFromForm(form)
    expect([sent.runLimitUsd, sent.runLimitAds, sent.allowEngineFill]).toEqual([0.5, 40, true])
  })
})

describe('a walk to a target is a gap, never a queue', () => {
  const walk = () => run({
    paid: {
      limits: { usd: 1, ads: 50 }, spentUsd: 0.4, ads: 50, waiting: 193,
      groups: { rank: { reading: { candidates: 300, done: 50, failed: 0, waiting: 193, stopped: 'run_ads', matched: 50, inList: 7, target: 200 } } },
    },
  })
  it('says how short of the target the list is, and not that ads wait', () => {
    const { lines } = paidSummary(walk())
    expect(lines[0]).toContain('Walk progress 7 of 200, stopped by the ads-per-run limit')
    expect(lines[0]).toContain('193 short of the target')
    expect(lines[0]).not.toContain('waiting')
  })
  it('keeps the gap out of the badge count; ads that really wait are still counted', () => {
    expect(statusLabel('waiting', walk())).toBe('Completed, 193 short of the target')
    const both = walk()
    both.paid.waiting = 205 // the run's total: the gap's 193 and the backlog's 12
    both.paid.groups.backlog = { classification: { candidates: 30, done: 15, failed: 0, waiting: 12, stopped: 'run_usd' } }
    expect(statusLabel('waiting', both)).toBe('Completed, 12 ads waiting')
  })
})

describe('the Recommended window apart from the walk (owner brief 2026-12-14)', () => {
  it('says the window now with the Saved/Keep ads beside it, and nothing while the figures are unread', () => {
    expect(recommendedNowText({ recommendedWindow: 198, recommendedExtras: 8, matchTarget: 200 })).toBe('Recommended window now 198 of 200, plus 8 Saved/Keep')
    expect(recommendedNowText({ recommendedWindow: 12, recommendedExtras: 0, matchTarget: null })).toBe('Recommended window now 12')
    expect(recommendedNowText(null)).toBeNull()
  })
  it('the 429 share is of the requests the record holds, searches and descriptions together; no count, no share', () => {
    expect(rateLimitShare({ searchHttpAttempts: 300, searchAbsorbed429: 30, descriptions: { httpAttempts: 100, absorbed429: 20 } })).toEqual({ requests: 400, answered429: 50, percent: 12.5 })
    expect(rateLimitShare({ name: 'jobspy' })).toBeNull()
  })
})
