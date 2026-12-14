// Paste description for an ad this browser does not hold (only the server's ledger does) and for a stored one.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadJobs, saveJobs } from '../../src/modules/jobs/jobStorage.js'
import { getStoredJob, invalidateJobs } from '../../src/modules/jobs/jobsStore.js'
import { pasteDescription } from '../../src/modules/jobs/pasteDescription.js'

const items = new Map()
const STORED = { jobId: 'stored-1', status: 'saved', title: 'Backend', company: 'Zed', jobUrl: 'https://jobs.example/1', matchScore: 50, description: 'x' }
const LEDGER_ONLY = 'ledger-only-1'
const TEXT = 'A pasted ad text that is long enough to be taken as an ad.'
const json = (status, body) => ({ status, json: async () => body })
const scored = (jobId) => ({ jobId, title: 'Backend', company: 'Zed', description: TEXT, matchScore: 71, status: 'new', notes: 'must not be copied' })

beforeEach(() => {
  items.clear()
  vi.stubGlobal('localStorage', { getItem: (k) => items.get(k) ?? null, setItem: (k, v) => { items.set(k, v) }, removeItem: (k) => { items.delete(k) } })
  vi.stubGlobal('window', new EventTarget())
  saveJobs({ meta: null, jobs: [STORED], filters: {}, importedAt: null })
  invalidateJobs()
})
afterEach(() => vi.unstubAllGlobals())

describe('ledger-only ad', () => {
  it('sends the text to the server and adds nothing to the browser list', async () => {
    const before = JSON.stringify(loadJobs())
    const fetchFn = vi.fn(async () => json(200, { ok: true, job: scored(LEDGER_ONLY) }))
    const result = await pasteDescription(LEDGER_ONLY, TEXT, { fetchFn })
    expect(fetchFn).toHaveBeenCalledTimes(1)
    expect(JSON.parse(fetchFn.mock.calls[0][1].body)).toEqual({ jobId: LEDGER_ONLY, text: TEXT })
    expect(result).toMatchObject({ ok: true, stored: false })
    expect(getStoredJob(LEDGER_ONLY)).toBeFalsy()
    expect(JSON.stringify(loadJobs())).toBe(before)
  })

  it('the server\'s not_in_history answer is what the owner sees for an unknown id', async () => {
    const result = await pasteDescription('unknown', TEXT, { fetchFn: async () => json(404, { ok: false, error: 'not_in_history' }) })
    expect(result).toMatchObject({ ok: false, reason: 'not_in_history' })
  })
})

describe('stored ad (unchanged behaviour)', () => {
  it('patches the scored fields onto the stored record and keeps the owner\'s fields', async () => {
    const result = await pasteDescription(STORED.jobId, TEXT, { fetchFn: async () => json(200, { ok: true, job: scored(STORED.jobId) }) })
    expect(result).toMatchObject({ ok: true, stored: true })
    expect(getStoredJob(STORED.jobId)).toMatchObject({ matchScore: 71, description: TEXT, status: 'saved' })
    expect(getStoredJob(STORED.jobId).notes).toBeUndefined()
  })
})
