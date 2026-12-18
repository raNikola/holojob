// Test seed: a job-state document put straight into the database of a temp root (the store has no file to write since stage 7).
import fs from 'node:fs'
import path from 'node:path'
import { connect } from '../../../scripts/db/connect.js'

export function seedJobState(root, doc) {
  const data = path.join(root, 'data')
  fs.mkdirSync(data, { recursive: true })
  const db = connect(path.join(data, 'db', 'holojob.db'))
  try {
    db.exec('BEGIN IMMEDIATE')
    db.prepare('DELETE FROM job_state').run()
    for (const [key, e] of Object.entries(doc.jobs ?? {})) db.prepare('INSERT INTO job_state (match_key, job_id, status, status_at, keep, rev) VALUES (?, ?, ?, ?, ?, 0)').run(key, e.jobId, e.status, e.statusAt ?? null, e.keep ? 1 : 0)
    for (const k of ['version', 'updatedAt']) db.prepare("INSERT OR REPLACE INTO store_docs (store, key, value_json) VALUES ('job_state', ?, ?)").run(k, JSON.stringify(doc[k] ?? (k === 'version' ? 1 : null)))
    db.exec('COMMIT')
  } finally {
    db.close()
  }
}
