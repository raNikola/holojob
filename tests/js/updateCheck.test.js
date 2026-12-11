import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  autoCheckDue, checkNow, compareVersions, describeState, isMajorNewer, isNewer, listDirectDependencies, markSeen, saveSettings, tick,
} from '../../scripts/update-check.js'

let root
let clock

const at = (iso) => () => new Date(iso)
const DAY = 24 * 60 * 60 * 1000

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'update-check-'))
  clock = new Date('2026-12-09T10:00:00Z')
  fs.writeFileSync(path.join(root, 'requirements.txt'), 'python-jobspy==1.4.0\nurllib3==2.8.0\npandas==2.3.3\npytest==8.4.1\n')
  fs.writeFileSync(path.join(root, 'requirements-jobdrop.txt'), 'curl-cffi==0.7.4\njobdrop==2.10.0\npandas==2.3.3\n')
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ dependencies: { react: '^19.2.6', '@scope/pkg': '^1.0.0' }, devDependencies: { vite: '^8.0.0' } }))
  fs.writeFileSync(path.join(root, 'package-lock.json'), JSON.stringify({ packages: { 'node_modules/react': { version: '19.2.7' }, 'node_modules/@scope/pkg': { version: '1.0.3' } } }))
})

afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

/** A registry that answers from a table and records every URL asked. */
function registry(latest, { failOn } = {}) {
  const asked = []
  const fetchImpl = async (url) => {
    asked.push(url)
    const name = decodeURIComponent(url.split('/').filter(Boolean).at(url.includes('pypi.org') ? -2 : -2))
    if (failOn && name.includes(failOn)) return { ok: false, status: 503, json: async () => ({}) }
    const version = latest[name] ?? '0.0.1'
    return { ok: true, status: 200, json: async () => (url.includes('pypi.org') ? { info: { version } } : { version }) }
  }
  return { fetchImpl, asked }
}

describe('version comparison', () => {
  it('orders releases, post releases, pre-releases and calendar versions', () => {
    expect(isNewer('2.3.3', '2.3.4')).toBe(true)
    expect(isNewer('2.9.0.post0', '2.9.0.post1')).toBe(true)
    expect(isNewer('2.9.0', '2.9.0.post0')).toBe(true)
    expect(isNewer('2.9.0.post0', '2.9.0')).toBe(false)
    expect(isNewer('2026.10.19', '2026.11.20')).toBe(true)
    expect(isNewer('202610', '202611')).toBe(true)
    expect(isNewer('1.4', '1.4.0')).toBe(false)
    expect(isNewer('1.9.0', '1.10.0')).toBe(true)
  })

  it('never calls an older, equal, pre-release or unreadable latest version newer', () => {
    expect(isNewer('2.4.0', '2.3.9')).toBe(false)
    expect(isNewer('2.4.0', '2.4.0')).toBe(false)
    expect(isNewer('2.4.0', '2.5.0rc1')).toBe(true) // a newer release number counts even as a pre-release the registry calls latest
    expect(isNewer('2.4.0', '2.4.0rc1')).toBe(false)
    expect(isNewer('2.4.0', '2.4.0-next.5')).toBe(false)
    expect(compareVersions('abc', '1.0')).toBeNull()
  })
})

describe('which packages are checked', () => {
  it('takes only the direct ones, pinned at the lock file version for npm, and no dev dependencies', () => {
    const rows = listDirectDependencies(root).map((d) => `${d.ecosystem}:${d.name}=${d.pinned}`)
    expect(rows).toEqual([
      'pypi:python-jobspy=1.4.0', 'pypi:pandas=2.3.3', 'pypi:pytest=8.4.1', // urllib3 is transitive
      'pypi:jobdrop=2.10.0', // curl-cffi and pandas of the JobDrop file are not direct there
      'npm:react=19.2.7', 'npm:@scope/pkg=1.0.3',
    ])
  })
})

describe('the interval', () => {
  it('checks at once when it never ran, then not again within the interval, then again after it', async () => {
    const { fetchImpl, asked } = registry({ 'python-jobspy': '1.5.0' })
    tick(root, { fetchImpl, now: at(clock.toISOString()) })
    await new Promise((r) => setTimeout(r, 50))
    const first = asked.length
    expect(first).toBe(6)
    expect(describeState(root).items.find((i) => i.name === 'python-jobspy')).toMatchObject({ pinned: '1.4.0', latest: '1.5.0', newer: true })

    tick(root, { fetchImpl, now: at(new Date(clock.getTime() + 2 * DAY).toISOString()) })
    await new Promise((r) => setTimeout(r, 50))
    expect(asked.length).toBe(first) // 2 days < the default 3

    tick(root, { fetchImpl, now: at(new Date(clock.getTime() + 3 * DAY).toISOString()) })
    await new Promise((r) => setTimeout(r, 50))
    expect(asked.length).toBe(first * 2)
  })

  it('makes no automatic check when switched off, and a manual check is always allowed', async () => {
    const { fetchImpl, asked } = registry({})
    expect(saveSettings(root, { enabled: false })).toEqual({ ok: true })
    tick(root, { fetchImpl, now: at(clock.toISOString()) })
    await new Promise((r) => setTimeout(r, 30))
    expect(asked).toEqual([])
    await checkNow(root, { fetchImpl, now: at(clock.toISOString()) })
    await checkNow(root, { fetchImpl, now: at(clock.toISOString()) })
    expect(asked.length).toBe(12)
  })

  it('a manual check postpones the automatic one, and the interval is 1 to 90 whole days', () => {
    expect(saveSettings(root, { intervalDays: 0 }).error).toMatch(/whole number/)
    expect(saveSettings(root, { intervalDays: 1.5 }).error).toBeTruthy()
    expect(saveSettings(root, { intervalDays: 91 }).error).toBeTruthy()
    expect(saveSettings(root, { intervalDays: 1 })).toEqual({ ok: true })
    const state = (lastAttemptAt, lastAutoAttemptAt) => ({ settings: { enabled: true, intervalDays: 1 }, lastAttemptAt, lastAutoAttemptAt })
    const now = new Date('2026-12-09T10:00:00Z')
    expect(autoCheckDue(state('2026-12-09T09:00:00Z', null), now)).toBe(false)
    expect(autoCheckDue(state('2026-12-08T09:00:00Z', null), now)).toBe(true)
    expect(autoCheckDue(state('2026-12-08T09:00:00Z', '2026-12-09T01:00:00Z'), now)).toBe(false) // never two automatic checks in a day
  })
})

describe('a failed fetch', () => {
  it('changes no stored result, is not retried before the next interval, and a manual check reports it', async () => {
    const good = registry({ 'python-jobspy': '1.5.0' })
    await checkNow(root, { fetchImpl: good.fetchImpl, now: at(clock.toISOString()) })
    const before = JSON.stringify(describeState(root).items)

    const bad = registry({}, { failOn: 'react' })
    const later = new Date(clock.getTime() + 4 * DAY)
    tick(root, { fetchImpl: bad.fetchImpl, now: at(later.toISOString()) })
    await new Promise((r) => setTimeout(r, 50))
    expect(JSON.stringify(describeState(root).items)).toBe(before)
    const asked = bad.asked.length
    expect(asked).toBeGreaterThan(0)

    tick(root, { fetchImpl: bad.fetchImpl, now: at(new Date(later.getTime() + 2 * DAY).toISOString()) })
    await new Promise((r) => setTimeout(r, 50))
    expect(bad.asked.length).toBe(asked) // not retried inside the interval

    await expect(checkNow(root, { fetchImpl: bad.fetchImpl, now: at(later.toISOString()) })).rejects.toThrow(/503/)
    expect(JSON.stringify(describeState(root).items)).toBe(before)
  })
})

describe('the stored state and the toast', () => {
  it('writes a private file in the given root only, and asks for the toast once per result', async () => {
    const { fetchImpl } = registry({ react: '19.3.0' })
    await checkNow(root, { fetchImpl, now: at(clock.toISOString()) })
    const file = path.join(root, 'data/config/update-check.json')
    expect(fs.statSync(file).mode & 0o777).toBe(0o600)
    expect(describeState(root)).toMatchObject({ newerCount: 1, unseenNewer: true })
    markSeen(root)
    expect(describeState(root).unseenNewer).toBe(false)
    await checkNow(root, { fetchImpl, now: at(new Date(clock.getTime() + DAY).toISOString()) })
    expect(describeState(root).unseenNewer).toBe(true) // a new result is announced again
  })

  it('names the JobDrop pin and its own environment on the jobdrop row', async () => {
    await checkNow(root, { fetchImpl: registry({}).fetchImpl, now: at(clock.toISOString()) })
    const row = describeState(root).items.find((i) => i.name === 'jobdrop')
    expect(row.note).toMatch(/pinned version/)
    expect(row.note).toMatch(/curl-cffi<0\.8/)
  })
})

describe('major versions', () => {
  it('marks a newer version whose first number is higher; under 1.0 the second number is the first', () => {
    expect(isMajorNewer('2.3.1', '3.0.0')).toBe(true)
    expect(isMajorNewer('2.3.1', '2.9.0')).toBe(false)
    expect(isMajorNewer('0.4.2', '0.5.0')).toBe(true)
    expect(isMajorNewer('0.4.2', '0.4.9')).toBe(false)
    expect(isMajorNewer('0.9.0', '1.0.0')).toBe(true)
    expect(isMajorNewer('3.0.0', '2.0.0')).toBe(false) // not newer at all
    expect(isMajorNewer('not-a-version', '9.0.0')).toBe(false) // an unreadable version is never called newer
  })
})
