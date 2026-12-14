import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import * as store from '../../scripts/application-store.js'
import { atApplyOf } from '../../src/modules/applications/atApply.js'
import { CHANNELS } from '../../src/modules/applications/applicationEnums.js'

// What the owner saw on the ad is frozen on the attempt (brief 2026-12-14); the store must keep it and refuse a malformed one.
let root
const now = () => new Date('2026-12-14T09:00:00.000Z')
const body = (attempt = {}) => ({
  requestId: crypto.randomUUID(),
  posting: { title: 'Product Manager', company: 'Acme', description: 'text' },
  attempt: { channel: 'linkedin', appliedDate: '2026-12-14', cv: { kind: 'unknown' }, ...attempt },
})

beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'at-apply-')) })
afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

describe('attempt.atApply', () => {
  it('is kept on the stored attempt, with capturedAt stamped by the server and a client value refused', async () => {
    const atApply = { fit: 77, fitCurrent: false, match: 84, matchLabel: 'Good match', matchBand: 'main' }
    const { application } = await store.createApplication(root, body({ atApply }), { now })
    expect(application.attempt.atApply).toEqual({ ...atApply, capturedAt: '2026-12-14T09:00:00.000Z' })
    const reread = JSON.parse(fs.readFileSync(path.join(root, 'data/applications/applications.json'), 'utf8'))
    expect(reread.applications[application.id].attempt.atApply.match).toBe(84)
    await expect(store.createApplication(root, body({ atApply: { ...atApply, capturedAt: '2020-01-01' } }), { now })).rejects.toThrow(/capturedAt/)
  })

  it('is left out when the client sends none, and malformed values are refused', async () => {
    expect((await store.createApplication(root, body(), { now })).application.attempt).not.toHaveProperty('atApply')
    for (const bad of [{ match: 101 }, { match: 'x' }, { matchBand: 'great' }, { fit: 'Strong' }, { fit: 101 }, { fitCurrent: 77 }, { fitCategory: 'Strong' }, { extra: 1 }]) {
      await expect(store.createApplication(root, body({ atApply: bad }), { now })).rejects.toThrow()
    }
  })

  it('accepts the linkedin channel', async () => {
    expect(CHANNELS).toContain('linkedin')
    expect((await store.createApplication(root, body(), { now })).application.attempt.channel).toBe('linkedin')
  })
})

describe('atApplyOf', () => {
  it('reads Fit, Match and the band under the given thresholds; an ad without them gives nulls', () => {
    const job = { fitCategory: 'Strong', fitCurrent: true, matchScore: 77, jobopsCurrent: false, matchPercent: 80, qualification: 'matched', matchLabel: 'Good' }
    expect(atApplyOf(job, { high: 90, main: 65 })).toEqual({ fit: 77, fitCurrent: false, match: 80, matchLabel: 'Good', matchBand: 'main' })
    expect(atApplyOf(job, { high: 75, main: 65 }).matchBand).toBe('high')
    expect(atApplyOf({}, null)).toEqual({ fit: null, fitCurrent: null, match: null, matchLabel: null, matchBand: null })
  })
})
