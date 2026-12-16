// Per-domain revisions: a change in one domain moves one name and makes the other browser refresh only that domain. The server side is the real stamp code on a temp folder.
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { patchOwnerData } from '../../scripts/ad-owner-store.js'
import { connect } from '../../scripts/db/connect.js'
import { closeStoreDbs } from '../../scripts/db/storage.js'
import { domainRevisions } from '../../scripts/job-list.js'
import { patchState } from '../../scripts/job-state-store.js'
import { DOMAINS, refreshChangedDomains, resetDomainRevisions } from '../../src/modules/jobs/domainRevisions.js'
import { tempDir } from './db/helpers.js'

const K = 'url:https://x.example/1'
let root
beforeEach(() => {
  root = tempDir('revisions-')
  const data = path.join(root, 'data')
  fs.mkdirSync(path.join(data, 'config'), { recursive: true })
  connect(path.join(data, 'db', 'holojob.db')).close()
  fs.writeFileSync(path.join(data, 'config', 'storage.json'), JSON.stringify({ ad_owner_data: 'sqlite' }))
  resetDomainRevisions()
})
afterEach(() => closeStoreDbs())

describe('the names the server gives', () => {
  it('a note moves the owner name and no other', async () => {
    const before = domainRevisions(root)
    await patchOwnerData(root, { key: K, jobId: 'j1', patch: { notes: 'a note' }, baseRev: null })
    const after = domainRevisions(root)
    expect(after.owner).not.toBe(before.owner)
    for (const d of DOMAINS.filter((x) => x !== 'owner')) expect(after[d], d).toBe(before[d])
  })

  it('a status or Keep moves the state name and no other', async () => {
    const before = domainRevisions(root)
    await patchState(root, { key: K, jobId: 'a1b2c3d4e5f60718', patch: { status: 'saved' } })
    const after = domainRevisions(root)
    expect(after.state).not.toBe(before.state)
    for (const d of DOMAINS.filter((x) => x !== 'state')) expect(after[d], d).toBe(before[d])
  })
})

describe('browser B after a change in browser A', () => {
  it('refreshes only the owner data, and nothing when nothing moved', async () => {
    const serve = () => vi.fn(async () => ({ ok: true, json: async () => ({ ok: true, revisions: domainRevisions(root) }) }))
    const calls = []
    const handlers = Object.fromEntries(DOMAINS.map((d) => [d, async () => { calls.push(d) }]))
    expect(await refreshChangedDomains(handlers, { fetchFn: serve() })).toEqual(DOMAINS) // the first look refreshes everything once
    calls.length = 0
    expect(await refreshChangedDomains(handlers, { fetchFn: serve() })).toEqual([])
    await patchOwnerData(root, { key: K, jobId: 'j1', patch: { notes: 'from browser A' }, baseRev: null })
    expect(await refreshChangedDomains(handlers, { fetchFn: serve() })).toEqual(['owner'])
    expect(calls).toEqual(['owner'])
  })

  it('refreshes everything when the server cannot say', async () => {
    const calls = []
    const handlers = Object.fromEntries(DOMAINS.map((d) => [d, async () => { calls.push(d) }]))
    await refreshChangedDomains(handlers, { fetchFn: vi.fn(async () => { throw new Error('offline') }) })
    expect(calls).toEqual(DOMAINS)
  })
})
