// The owner's audit of the Recommended list (brief 2026-12-19): counts only, over a synthetic data directory (the all-ads Python step is a fake child process).
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { clearListIndex } from '../../scripts/job-list.js'
import { EXPIRY_CHECKED, auditTopList, formatAudit } from '../../scripts/audit-top-list.js'
import { seedJobState } from './db/seedState.js'
import { cutOver } from './db/cutOver.js'

const NOW = Date.parse('2026-12-19T12:00:00Z')
const iso = (days) => new Date(NOW - days * 86_400_000).toISOString()
const SOURCES = [['jobspy', 'linkedin', 'https://www.linkedin.com/jobs/view/'], ['workable', 'workable', 'https://jobs.workable.com/view/'], ['stapply', 'stapply', 'https://jobs.lever.co/x/']]
const ads = ['a', 'b', 'c', 'd', 'e', 'f'].map((id, i) => {
  const [provider, site, address] = SOURCES[i % 3]
  return {
    jobId: id, title: `SECRET-TITLE ${id}`, company: `SECRET-CO ${id}`, location: 'Remote', site, provider, jobUrl: `${address}${id}`, description: 'ad text '.repeat(20), isRemote: true,
    matchScore: 70, matchLabel: 'Good', priority: 'P1', applyRecommendation: 'Maybe', blockedBy: [], dataStatus: 'ok', jobopsScore: 90 - i * 5, datePosted: iso(1), firstSeen: iso(i * 3),
  }
})
const listRow = (r) => ({
  jobId: r.jobId, title: r.title, company: r.company, location: r.location, jobUrl: r.jobUrl, provider: r.provider, site: r.site, isRemote: true, datePosted: r.datePosted,
  salary: null, expiresAt: null, firstSeen: r.firstSeen, lastSeen: iso(0), closedAt: null, absentSince: null, class: 'found', reason: 'found', reasonCode: null, from: 'ledger', copyGroup: null, matchScore: null,
})
const spawnFn = () => {
  const child = new EventEmitter()
  child.stdout = new EventEmitter()
  setImmediate(() => { child.stdout.emit('data', Buffer.from(JSON.stringify({ ok: true, meta: {}, rows: ads.map(listRow) }))); child.emit('close', 0) })
  return child
}
let root
afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

it('counts the window by source and age, protected ads apart, and prints no ad', async () => {
  clearListIndex()
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'audit-top-'))
  fs.mkdirSync(path.join(root, 'data/jobs'), { recursive: true })
  fs.writeFileSync(path.join(root, 'data/jobs/scored_jobs.json'), JSON.stringify({ meta: { generatedAt: iso(0) }, jobs: ads }))
  cutOver(root, 'scored_jobs')
  seedJobState(root, { version: 1, updatedAt: iso(0), jobs: { [`url:${ads[5].jobUrl}`]: { jobId: 'f', status: 'saved', statusAt: iso(0), keep: false } } })

  const result = await auditTopList({ root, spawnFn, now: () => NOW, readSettings: async () => ({ minFitScore: 50, matchTarget: 3, activeWindowDays: 30 }) })
  const sum = (counts) => Object.values(counts).reduce((a, b) => a + b, 0)
  expect(result.window.ads).toBe(3)
  expect(sum(result.window.bySource)).toBe(3)
  expect(sum(result.window.byAge)).toBe(3)
  expect(result.window.expiryCheckable + result.window.notCheckable).toBe(3)
  expect(result.window.expiryCheckable).toBe(2) // the Workable and the Lever one
  expect(result.protected).toEqual({ shownInRecommended: 1, inActive: 1 })
  expect(result.active.ads).toBe(6)
  expect(formatAudit(result)).not.toMatch(/SECRET|https?:\/\/|ad text/)
})

it('names the same checkable sources as the expiry check', () => {
  const python = fs.readFileSync('python/job_discovery/expiry_check.py', 'utf8')
  const rules = python.slice(python.indexOf('RULES = {'), python.indexOf('SOURCE_NAMES'))
  expect([...rules.matchAll(/\("(\w+)", "([\w.]+)"\)/g)].map((m) => [m[1], m[2]])).toEqual(EXPIRY_CHECKED)
})
