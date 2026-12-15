// A scheduled run and a skipped occurrence on Activity (owner brief 2026-12-15): the reason is shown, never withheld, and the card says "Scheduled".
import { describe, expect, it } from 'vitest'
import { message, project } from '../../scripts/run-history.js'
import skipReasons from '../../src/data/scheduleSkipReasons.json'
import { isSkippedOccurrence, outcomeLabel, statusSentence, triggerText } from '../../src/modules/activity/runView.js'

const base = { runId: 'sk1', trigger: 'scheduled', startedAt: '2026-12-16T06:00:00+00:00', finishedAt: '2026-12-16T06:00:01+00:00', sources: [], issues: [], steps: [], runType: 'full' }

describe('a skipped scheduled occurrence', () => {
  it('shows its reason in words for every fixed reason, and is badged Skipped', () => {
    for (const [code, words] of Object.entries(skipReasons)) {
      const run = project({ ...base, status: 'skipped', schedule: { id: 'sch-1', name: 'Morning', scheduledAt: '2026-12-16T06:00:00+00:00', skipReason: code }, issues: [{ level: 'warning', source: null, message: words }] })
      expect(run.issues[0].message).toBe(words)
      expect(statusSentence(run)).toBe(words)
      expect(outcomeLabel(run)).toBe('Skipped')
      expect(isSkippedOccurrence(run)).toBe(true)
      expect(triggerText(run)).toBe('Scheduled: Morning')
    }
  })
  it('an unknown reason code or a bad schedule id is dropped, and a text of its own is withheld', () => {
    const run = project({ ...base, status: 'skipped', schedule: { id: 'bad id!', skipReason: 'x' } })
    expect(run.schedule).toBeNull()
    expect(message('Scheduled run skipped — because of something we did not write')).toMatch(/details withheld/)
    expect(project({ ...base, status: 'skipped', schedule: { id: 'sch-1', skipReason: 'made_up' } }).schedule.skipReason).toBeNull()
  })
})

describe('a scheduled run that ran the free steps only', () => {
  it('says the paid budget was used up and keeps the stop words', () => {
    const run = project({ ...base, status: 'waiting', schedule: { id: 'sch-1', scheduledAt: '2026-12-16T06:00:00+00:00', freeOnly: 'daily' }, issues: [{ level: 'warning', source: null, message: 'Paid budget used up: paid steps skipped' }, { level: 'warning', source: null, message: 'Stopped: daily AI budget (reading)' }] })
    expect(run.schedule.freeOnly).toBe('daily')
    expect(run.issues.map((i) => i.message)).toEqual(['Paid budget used up: paid steps skipped', 'Stopped: daily AI budget (reading)'])
    expect(statusSentence(run)).toMatch(/daily paid budget was used up, so only the free steps ran/)
    expect(triggerText(run)).toBe('Scheduled')
  })
})
