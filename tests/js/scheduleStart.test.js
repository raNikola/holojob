// One occurrence to one run: the action sets, the skip reasons, and what the scheduler passes to the real start functions. No process, no file.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { busyReason, createStarter, activeRun, recentRunCosts } from '../../scripts/schedule-start.js'

const sched = (actions, over = {}) => ({ id: 'a', name: 'Morning', actions, freeOnlyWhenBudgetUsed: true, ...over })
const AT = { scheduledAt: '2026-12-16T06:00:00.000Z' }

function rig({ startAnswer = { status: 202, body: { ok: true, runId: 'run1' } }, busy = false, active = null, country = 'Serbia', problem = null, scoreResult = { exitCode: 0, ok: true }, recorded = true } = {}) {
  const calls = { start: [], score: [], skip: [] }
  let n = 0
  const starter = createStarter({
    start: async (body, options) => { calls.start.push({ body, options }); return startAnswer },
    score: async (options) => { calls.score.push(options); if (scoreResult instanceof Error) throw scoreResult; return scoreResult },
    inputProblem: () => problem,
    hasRecord: () => recorded,
    busy: async () => busy,
    active: () => active,
    skipRecord: async (args) => { calls.skip.push(args); return 0 },
    country: () => country,
    newId: () => `id${++n}`,
  })
  return { starter, calls }
}

describe('which run an action set starts', () => {
  it('Full starts the full pipeline with the mirrors\' country and says how to treat a used-up budget', async () => {
    const { starter, calls } = rig()
    expect(await starter(sched(['full', 'pending', 'expiry', 'score']), AT)).toEqual({ outcome: 'started', runId: 'run1' })
    expect(calls.start).toHaveLength(1)
    expect(calls.start[0].body).toEqual({ mode: 'full', country: 'Serbia' })
    expect(calls.start[0].options.schedule).toEqual({ id: 'a', scheduledAt: AT.scheduledAt, name: 'Morning', whenBudgetUsedUp: 'free' })
  })
  it('passes no country when the mirrors have none (discovery then says so itself), and "skip" when the option is off', async () => {
    const { starter, calls } = rig({ country: '' })
    await starter(sched(['full'], { freeOnlyWhenBudgetUsed: false, name: '' }), AT)
    expect(calls.start[0].body).toEqual({ mode: 'full' })
    expect(calls.start[0].options.schedule).toMatchObject({ whenBudgetUsedUp: 'skip', name: null })
  })
  it('Pending with Expiry is one Process pending run (it runs the expiry check first); Expiry alone is the expiry run', async () => {
    const { starter, calls } = rig()
    await starter(sched(['pending', 'expiry']), AT)
    await starter(sched(['expiry', 'score']), AT)
    await starter(sched(['expiry']), AT)
    expect(calls.start.map((c) => c.body)).toEqual([{ mode: 'pending' }, { mode: 'expiry' }, { mode: 'expiry' }])
    expect(calls.score).toEqual([])
  })
  it('Recalculate alone is local scoring with the scheduled identity, and no paid-budget option applies', async () => {
    const { starter, calls } = rig()
    const result = await starter(sched(['score']), AT)
    expect(result).toEqual({ outcome: 'started', runId: 'id1' })
    expect(calls.start).toEqual([])
    expect(calls.score[0]).toEqual({ runId: 'id1', schedule: { id: 'a', scheduledAt: AT.scheduledAt, name: 'Morning' } })
  })
})

describe('a scheduled Recalculate never fails silently', () => {
  const settle = () => new Promise((resolve) => setImmediate(resolve))
  const schedule = { id: 'a', scheduledAt: AT.scheduledAt, name: 'Morning' }

  it('missing tools, intelligence or jobs are a recorded skip with their own reason, and nothing is spawned', async () => {
    for (const problem of ['not_set_up', 'no_intelligence', 'no_jobs']) {
      const { starter, calls } = rig({ problem })
      expect(await starter(sched(['score']), AT)).toEqual({ outcome: 'skipped', reason: problem, runId: 'id1' })
      expect(calls.score).toEqual([])
      expect(calls.skip).toEqual([{ runId: 'id1', mode: 'recalculate', reason: problem, schedule }])
    }
  })
  it('a process that finds the lock taken (exit 75) is recorded as skipped under the run id the table already holds', async () => {
    const { starter, calls } = rig({ scoreResult: { exitCode: 75, ok: false }, active: { trigger: 'manual', runType: 'full' }, recorded: false })
    expect(await starter(sched(['score']), AT)).toEqual({ outcome: 'started', runId: 'id1' })
    await settle()
    expect(calls.skip).toEqual([{ runId: 'id1', mode: 'recalculate', reason: 'manual_active', schedule }])
  })
  it('a process that failed to start and left no record, or a spawn error, is recorded as not started; one that left its own record is not doubled', async () => {
    for (const scoreResult of [{ exitCode: 1, ok: false }, new Error('spawn failed')]) {
      const { starter, calls } = rig({ scoreResult, recorded: false })
      await starter(sched(['score']), AT)
      await settle()
      expect(calls.skip.map((s) => [s.runId, s.reason])).toEqual([['id1', 'not_started']])
    }
    const failedButRecorded = rig({ scoreResult: { exitCode: 1, ok: false }, recorded: true })
    await failedButRecorded.starter(sched(['score']), AT)
    await settle()
    expect(failedButRecorded.calls.skip).toEqual([])
  })
})

describe('skipped, never queued, never silent', () => {
  it('names who holds the lock: the previous scheduled run, Process pending, a manual run, or something else', () => {
    expect(busyReason({ trigger: 'scheduled', runType: 'full' })).toBe('scheduled_active')
    expect(busyReason({ trigger: 'scheduled', runType: 'pending' })).toBe('scheduled_active')
    expect(busyReason({ trigger: 'manual', runType: 'pending' })).toBe('pending_active')
    expect(busyReason({ trigger: 'manual', runType: 'full' })).toBe('manual_active')
    expect(busyReason({ trigger: 'manual', runType: 'recalculate' })).toBe('manual_active')
    expect(busyReason({ trigger: 'pipeline', runType: 'legacy' })).toBe('other_active')
    expect(busyReason(null)).toBe('other_active')
  })
  it('a busy answer writes a skipped record with that reason and starts nothing else', async () => {
    const { starter, calls } = rig({ startAnswer: { status: 409, body: { error: 'run_active' } }, active: { trigger: 'manual', runType: 'pending' } })
    expect(await starter(sched(['full']), AT)).toEqual({ outcome: 'skipped', reason: 'pending_active', runId: 'id1' })
    expect(calls.skip).toEqual([{ runId: 'id1', mode: 'full', reason: 'pending_active', schedule: { id: 'a', scheduledAt: AT.scheduledAt, name: 'Morning' } }])
  })
  it('a Recalculate that finds a run active is skipped before it starts anything', async () => {
    const { starter, calls } = rig({ busy: true, active: { trigger: 'scheduled', runType: 'full' } })
    expect(await starter(sched(['score']), AT)).toEqual({ outcome: 'skipped', reason: 'scheduled_active', runId: 'id1' })
    expect(calls.score).toEqual([])
    expect(calls.skip[0].mode).toBe('recalculate')
  })
  it('a missing intelligence, missing tools and a failed start each have their own reason', async () => {
    const cases = [[{ status: 422, body: { error: 'no_intelligence' } }, 'no_intelligence'], [{ status: 503, body: { error: 'no_python' } }, 'not_set_up'], [{ status: 504, body: { error: 'no_answer' } }, 'not_started'], [{ status: 500, body: {} }, 'not_started']]
    for (const [startAnswer, reason] of cases) {
      const { starter } = rig({ startAnswer })
      expect((await starter(sched(['pending']), AT)).reason).toBe(reason)
    }
  })
})

describe('reading the run history', () => {
  let dir
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'holojob-sched-')) })
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))
  const put = (stamp, id, record) => fs.writeFileSync(path.join(dir, `${stamp}-${id}.json`), JSON.stringify({ runId: id, ...record }))

  it('finds the newest run that still says running', () => {
    put('20261215T060000Z', 'old', { status: 'ok', trigger: 'manual', runType: 'full' })
    put('20261216T060000Z', 'cur', { status: 'running', trigger: 'scheduled', runType: 'full' })
    expect(activeRun(dir)).toEqual({ trigger: 'scheduled', runType: 'full' })
    expect(activeRun(path.join(dir, 'nowhere'))).toBeNull()
  })
  it('averages the paid cost of the last finished runs of one type, and leaves out free-only and unpriced ones', () => {
    for (const [i, usd] of [0.2, 0.4, 0.6].entries()) put(`2026121${i}T060000Z`, `f${i}`, { status: 'ok', runType: 'full', paid: { spentUsd: usd } })
    put('20261219T060000Z', 'free', { status: 'waiting', runType: 'full', paid: { spentUsd: 0 }, schedule: { freeOnly: 'daily' } })
    put('20261218T060000Z', 'failed', { status: 'failed', runType: 'full', paid: { spentUsd: 9 } })
    put('20261217T060000Z', 'p1', { status: 'ok', runType: 'pending', paid: { spentUsd: 0.1 } })
    put('20261216T060000Z', 'x', { status: 'ok', runType: 'expiry' })
    const costs = recentRunCosts(dir)
    expect(costs.full.runs).toBe(3)
    expect(costs.full.averageUsd).toBeCloseTo(0.4, 6)
    expect(costs.pending).toEqual({ runs: 1, averageUsd: 0.1 })
    expect(recentRunCosts(path.join(dir, 'nowhere'))).toEqual({ full: { runs: 0, averageUsd: null }, pending: { runs: 0, averageUsd: null } })
  })
})

describe('the trigger is an argument, never something a request can claim', () => {
  let dir
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'holojob-start-')); process.env.HOLOJOB_ANALYTICS_DIR = dir })
  afterEach(() => { delete process.env.HOLOJOB_ANALYTICS_DIR; fs.rmSync(dir, { recursive: true, force: true }) })

  async function startWith(body, options) {
    const { startRescrape } = await import('../../scripts/run-rescrape.js')
    let args
    const spawnFn = (python, a) => {
      args = a
      fs.mkdirSync(path.join(dir, 'runs'), { recursive: true })
      fs.writeFileSync(path.join(dir, 'runs', `20261216T060000Z-${a[a.indexOf('--run-id') + 1]}.json`), '{}')
      return { on() {}, unref() {} }
    }
    const answer = await startRescrape(body, { reconcile: async () => ({ busy: false }), writeMirrors: () => null, spawnFn, python: 'py', script: 'run_rescrape.py', ...options })
    return { answer, args }
  }

  it('a body that says it is scheduled starts a manual run', async () => {
    const { answer, args } = await startWith({ mode: 'pending', trigger: 'scheduled', schedule: { id: 'x', scheduledAt: 't' } })
    expect(answer.status).toBe(202)
    expect(args).not.toContain('--trigger')
    expect(args).not.toContain('--schedule-id')
  })
  it('the scheduler passes the identity and what to do when the paid budget is used up', async () => {
    const { answer, args } = await startWith({ mode: 'pending' }, { schedule: { id: 'sch-1', scheduledAt: '2026-12-16T06:00:00.000Z', name: 'Morning', whenBudgetUsedUp: 'skip' } })
    expect(answer.status).toBe(202)
    expect(args.slice(args.indexOf('--trigger'))).toEqual(['--trigger', 'scheduled', '--schedule-id', 'sch-1', '--scheduled-at', '2026-12-16T06:00:00.000Z', '--schedule-name', 'Morning', '--when-budget-used-up', 'skip'])
  })
})
