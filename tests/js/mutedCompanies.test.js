import { describe, expect, it } from 'vitest'
import { composeJobList } from '../../src/modules/jobs/allAds.js'
import { jobMatchKey } from '../../src/modules/jobs/jobStorage.js'
import fs from 'node:fs'
import { canMute, employerKey } from '../../src/modules/mutes/employerKey.js'
import { readMutedKeys } from '../../scripts/company-mutes.js'

const NOW = Date.parse('2026-12-10T12:00:00Z')
const row = (jobId, company, extra = {}) => ({ jobId, title: `Product Manager ${jobId}`, company, jobUrl: `https://x.test/${jobId}`, class: 'found', lastSeen: '2026-12-09T00:00:00Z', firstSeen: '2026-12-01T00:00:00Z', ...extra })
const compose = (server, extra = {}) => composeJobList({ server, reference: NOW, activeWindowDays: 14, ...extra })
const ids = (list) => list.map((r) => r.jobId).sort()

describe('muted companies', () => {
  const server = [row('a1', 'Acme Inc.'), row('a2', 'ACME'), row('b1', 'Beta Ltd')]
  const muted = new Set([employerKey('Acme')])

  it('hides the unprotected ads of a muted company from Active, whichever spelling the ad uses, and nothing else', () => {
    const list = compose(server, { mutedKeys: muted })
    expect(ids(list.active)).toEqual(['b1'])
  })

  it('the key is strict: another company that merely starts with the name is never hidden', () => {
    const others = [row('g1', 'Acme Group'), row('l1', 'Acme Labs'), row('t1', 'Acme Technologies'), row('a1', 'The Acme Co.')]
    expect(ids(compose(others, { mutedKeys: muted }).active)).toEqual(['g1', 'l1', 't1'])
  })

  it('both ports of the key agree on the shared cases', () => {
    const { cases } = JSON.parse(fs.readFileSync(new URL('../fixtures/employer-keys.json', import.meta.url), 'utf-8'))
    for (const [name, key] of cases) expect(employerKey(name)).toBe(key)
  })

  it('a mutes file still holding the old lenient keys mutes the same companies, by their stored names', () => {
    const dir = fs.mkdtempSync(`${process.env.TMPDIR || '/tmp'}/holojob-mutes-`)
    fs.mkdirSync(`${dir}/data/config`, { recursive: true })
    fs.writeFileSync(`${dir}/data/config/company-mutes.json`, JSON.stringify({ version: 1, muted: { acme: { name: 'Acme Group' } } }))
    expect([...readMutedKeys(dir)]).toEqual(['acme group'])
    fs.rmSync(dir, { recursive: true })
  })

  it('keeps every ad in History / All, marked, and writes no status', () => {
    const list = compose(server, { mutedKeys: muted })
    expect(ids(list.all)).toEqual(['a1', 'a2', 'b1'])
    const hidden = list.all.find((r) => r.jobId === 'a1')
    expect(hidden.mutedCompany).toBe(true)
    expect(hidden.status ?? null).toBe(compose(server).all.find((r) => r.jobId === 'a1').status ?? null)
  })

  it('Unmute restores everything: the list is the one there was before the mute', () => {
    const before = compose(server)
    expect(compose(server, { mutedKeys: new Set() })).toEqual(before)
    expect(ids(before.active)).toEqual(['a1', 'a2', 'b1'])
  })

  it('never hides a Saved ad or a Kept ad of a muted company', () => {
    const jobs = {
      [jobMatchKey(server[0])]: { status: 'saved' },
      [jobMatchKey(server[1])]: { keep: true },
    }
    const list = compose(server, { mutedKeys: muted, jobStateDoc: { version: 1, jobs } })
    expect(ids(list.active)).toEqual(['a1', 'a2', 'b1'])
  })

  it('does not hide an ad the owner applied to (it leaves Active as Applied, as it always did) and does not hide a hand-entered job', () => {
    const applied = compose(server, { mutedKeys: muted, withApplied: true, jobStateDoc: { version: 1, jobs: { [jobMatchKey(server[0])]: { status: 'applied_manually' } } } })
    expect(ids(applied.active)).toContain('a1')
    const manual = compose([row('m1', 'Acme', { manualEntry: true, class: undefined })], { mutedKeys: muted })
    expect(ids(manual.active)).toEqual(['m1'])
  })

  it('an aggregator placeholder is no company: no mute is offered, so a whole feed cannot be muted', () => {
    expect(canMute('Unknown')).toBe(false)
    expect(canMute('YC Startup')).toBe(false)
    expect(canMute('Acme Inc.')).toBe(true)
  })
})
