// The Python side of Re-scrape reads `list-active-groups.js` through `json.loads(stdout)` (backlog, expiry check, Recommended window, the Applied / Saved / Keep audit).
// Regression (run 9815668f67c9, 2026-12-18): with a store master in the database the Node connection logged its SQLite version on stdout, so every one of those steps was skipped.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { connect } from '../../scripts/db/connect.js'
import { tempDir } from './db/helpers.js'
import { cutOver } from './db/cutOver.js'

describe('list-active-groups with the database as master', () => {
  it('writes JSON and nothing else on stdout, in each mode', () => {
    const root = tempDir('active-groups-')
    const data = path.join(root, 'data')
    connect(path.join(data, 'db', 'holojob.db')).close()
    fs.mkdirSync(path.join(data, 'config'), { recursive: true })
    fs.writeFileSync(path.join(data, 'config', 'storage.json'), JSON.stringify({ job_state: 'sqlite' }))
    fs.mkdirSync(path.join(data, 'jobs'), { recursive: true })
    const seen = new Date().toISOString()
    const job = { jobId: 'a', title: 'T', company: 'C', location: 'L', jobUrl: 'https://x.example/a', provider: 'jobspy' }
    fs.writeFileSync(path.join(data, 'jobs', 'job_history.json'), JSON.stringify({ version: 1, generation: 1, lastImport: { runId: 'r1', meta: { providers: ['jobspy'] } }, jobs: { a: { job, provider: 'jobspy', firstSeen: seen, lastSeen: seen, seenUnder: 'k', lastRunId: 'r1' } } }))
    fs.writeFileSync(path.join(data, 'jobs', 'scored_jobs.json'), JSON.stringify({ meta: {}, jobs: [job] }))
    cutOver(path.dirname(data), 'scored_jobs', 'job_history')
    const run = (...mode) => JSON.parse(execFileSync(process.execPath, ['scripts/list-active-groups.js', '--root', root, ...mode], { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] }))

    expect(run('--detail').map((row) => row.id)).toEqual(['a'])
    expect(run()).toEqual([['a', 'unscored']])
    expect(run('--protected')).toEqual([])
  })
})
