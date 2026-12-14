// Employer page refresh for an ad this browser does not hold (it exists only in the server's ledger) and for a stored one.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadJobs, saveJobs } from '../../src/modules/jobs/jobStorage.js'
import { getStoredJob, invalidateJobs } from '../../src/modules/jobs/jobsStore.js'
import { acceptEmployerText, fetchEmployerText } from '../../src/modules/jobs/employerRefresh.js'

const items = new Map()
const STORED = { jobId: 'stored-1', status: 'saved', title: 'Backend', company: 'Zed', jobUrl: 'https://jobs.example/1', matchScore: 50, description: 'old' }
const LEDGER_ONLY = 'ledger-only-1'
const json = (status, body) => ({ status, json: async () => body })
const scored = (jobId) => ({ jobId, title: 'Backend', company: 'Zed', description: 'new text', matchScore: 71, status: 'new', notes: 'must not be copied' })

beforeEach(() => {
  items.clear()
  vi.stubGlobal('localStorage', { getItem: (k) => items.get(k) ?? null, setItem: (k, v) => { items.set(k, v) }, removeItem: (k) => { items.delete(k) } })
  vi.stubGlobal('window', new EventTarget())
  saveJobs({ meta: null, jobs: [STORED], filters: {}, importedAt: null })
  invalidateJobs()
})
afterEach(() => vi.unstubAllGlobals())

describe('ledger-only ad', () => {
  it('Fetch sends the request although the browser list does not hold the ad', async () => {
    const fetchFn = vi.fn(async () => json(200, { ok: true, diff: [{ op: 'add', text: 'x' }], identical: false }))
    const result = await fetchEmployerText(LEDGER_ONLY, 'https://acme.example/job', { fetchFn })
    expect(fetchFn).toHaveBeenCalledTimes(1)
    expect(JSON.parse(fetchFn.mock.calls[0][1].body)).toEqual({ jobId: LEDGER_ONLY, url: 'https://acme.example/job' })
    expect(result.ok).toBe(true)
  })

  it('the server\'s own not_in_history answer is what the owner sees for an unknown id', async () => {
    const fetchFn = async () => json(404, { ok: false, error: 'not_in_history' })
    const result = await fetchEmployerText('unknown', 'https://acme.example/job', { fetchFn })
    expect(result).toMatchObject({ ok: false, reason: 'not_in_history' })
  })

  it('Accept succeeds from the server answer and adds nothing to the browser list', async () => {
    const before = JSON.stringify(loadJobs())
    const result = await acceptEmployerText(LEDGER_ONLY, { fetchFn: async () => json(200, { ok: true, job: scored(LEDGER_ONLY) }) })
    expect(result).toMatchObject({ ok: true, stored: false })
    expect(getStoredJob(LEDGER_ONLY)).toBeFalsy()
    expect(JSON.stringify(loadJobs())).toBe(before)
  })
})

describe('stored ad (unchanged behaviour)', () => {
  it('Accept patches the scored fields onto the stored record and keeps the owner\'s fields', async () => {
    const result = await acceptEmployerText(STORED.jobId, { fetchFn: async () => json(200, { ok: true, job: scored(STORED.jobId) }) })
    expect(result).toMatchObject({ ok: true, stored: true })
    const job = getStoredJob(STORED.jobId)
    expect(job).toMatchObject({ matchScore: 71, description: 'new text', status: 'saved' })
    expect(job.notes).toBeUndefined()
  })
})
