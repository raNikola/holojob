// The Node side of the job history ledger as a master store (stage 3): the generation handshake reads the database, the readers and the full-state backup see
// the database's ledger and not the frozen file. Temp folders only; Python builds the database with the real cutover.
import fs from 'node:fs'
import path from 'node:path'
import AdmZip from 'adm-zip'
import { afterEach, describe, expect, it } from 'vitest'
import { closeStoreDbs } from '../../../scripts/db/storage.js'
import { createBackupStream, importBackupZip } from '../../../scripts/backup-handler.js'
import { ledgerStamp, readLedgerDocument, readLedgerJob } from '../../../scripts/master-store.js'
import { viewState } from '../../../scripts/view-guard.js'
import { runPython, tempDir } from './helpers.js'

const PREFIX = 'import sys, json, os\nfrom pathlib import Path\npython_dir = Path(os.environ["PYTHONPATH"])\n'
  + 'for sub in ("job_discovery", "job_scoring"):\n    sys.path.insert(0, str(python_dir / sub))\n'
  + 'from storage import cutover, master, storage_config as sc\nroot = Path(sys.argv[1])\ndata = root / "data"\n'

const LEDGER = (generation, text) => ({ generation, version: 1, jobs: { a: { firstSeen: 'x', job: { jobId: 'a', title: 'Product Manager', description: text } } } })

async function masterRoot() {
  const root = tempDir()
  const jobs = path.join(root, 'data', 'jobs')
  fs.mkdirSync(jobs, { recursive: true })
  fs.writeFileSync(path.join(jobs, 'job_history.json'), JSON.stringify(LEDGER(1, 'old text')))
  fs.writeFileSync(path.join(jobs, 'discovered_jobs.json'), JSON.stringify({ meta: { ledgerGeneration: 5 }, jobs: [] }))
  const out = await runPython(`${PREFIX}cutover.cutover(data, "job_history")\nmaster.write(data, "job_history", ${JSON.stringify(LEDGER(5, 'the text in the database'))})\n`.replace(/\btrue\b/g, 'True'), [root])
  expect(out.stderr).toBe('')
  return root
}

afterEach(() => closeStoreDbs())

describe('the ledger as a master store, seen from Node', () => {
  it('the generation handshake follows the database, not the frozen file', async () => {
    const root = await masterRoot()
    const jobs = path.join(root, 'data', 'jobs')
    const state = viewState({ jobsFile: path.join(jobs, 'discovered_jobs.json'), ledgerFile: path.join(jobs, 'job_history.json') })
    expect(state).toEqual({ consistent: true, ledgerGeneration: 5, viewGeneration: 5 })
    fs.writeFileSync(path.join(jobs, 'discovered_jobs.json'), JSON.stringify({ meta: { ledgerGeneration: 4 }, jobs: [] }))
    expect(viewState({ jobsFile: path.join(jobs, 'discovered_jobs.json'), ledgerFile: path.join(jobs, 'job_history.json') }).consistent).toBe(false)
  })

  it('a ledger kept anywhere else is read as the file it is', async () => {
    const root = await masterRoot()
    const scratch = path.join(root, 'scratch')
    fs.mkdirSync(scratch)
    fs.writeFileSync(path.join(scratch, 'job_history.json'), JSON.stringify(LEDGER(2, 't')))
    fs.writeFileSync(path.join(scratch, 'discovered_jobs.json'), JSON.stringify({ meta: { ledgerGeneration: 2 }, jobs: [] }))
    expect(viewState({ jobsFile: path.join(scratch, 'discovered_jobs.json'), ledgerFile: path.join(scratch, 'job_history.json') })).toEqual({ consistent: true, ledgerGeneration: 2, viewGeneration: 2 })
  })

  it('reads the whole document and one job, text included, and the stamp moves with a Python write', async () => {
    const root = await masterRoot()
    expect(readLedgerDocument(root)).toEqual(LEDGER(5, 'the text in the database'))
    expect(readLedgerJob(root, 'a')).toEqual({ jobId: 'a', title: 'Product Manager', description: 'the text in the database' })
    expect(readLedgerJob(root, 'missing')).toBeNull()
    const before = ledgerStamp(root)
    closeStoreDbs()
    const out = await runPython(`${PREFIX}master.write(data, "job_history", ${JSON.stringify(LEDGER(6, 'again'))})\n`, [root])
    expect(out.stderr).toBe('')
    expect(ledgerStamp(root)).not.toBe(before)
    expect(readLedgerDocument(root).generation).toBe(6)
  })

  it('the full-state backup carries the database ledger, and a restore never writes over the frozen file', async () => {
    const root = await masterRoot()
    const frozen = fs.readFileSync(path.join(root, 'data', 'jobs', 'job_history.json'))
    const chunks = []
    for await (const chunk of createBackupStream(root)) chunks.push(chunk)
    const zip = new AdmZip(Buffer.concat(chunks))
    expect(JSON.parse(zip.readAsText('data/jobs/job_history.json'))).toEqual(LEDGER(5, 'the text in the database'))
    expect(JSON.parse(zip.readAsText('backup-manifest.json')).masterStores).toEqual(['data/jobs/job_history.json'])
    const result = await importBackupZip(root, Buffer.concat(chunks))
    expect(result.refused.some((r) => r.startsWith('data/jobs/job_history.json'))).toBe(true)
    expect(result.restored).not.toContain('data/jobs/job_history.json')
    expect(fs.readFileSync(path.join(root, 'data', 'jobs', 'job_history.json')).equals(frozen)).toBe(true)
  })
})
