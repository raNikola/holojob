// The two runtimes share one file (SQLITE_MIGRATION_PLAN section 6): JS and Python read what the other wrote, and a Python writer and a
// Node writer on the same temp database lose nothing. Temp databases only. Python is `python3` (HOLOJOB_PYTHON overrides).
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { connect } from '../../../scripts/db/connect.js'
import { loadMigrations } from '../../../scripts/db/migrate.js'
import { updateWithRev } from '../../../scripts/db/rev.js'
import { tx } from '../../../scripts/db/tx.js'
import { pythonVersion, runPython, tempDir } from './helpers.js'

const ROW = { job_id: 'j-ü-1', match_key: 'mk|1', title: 'Product Manager — Niš', match_score: 61.25, jobops_score: 7, blocked: 0, row_json: '{"a":[1,2,{"b":null}],"s":"čćž"}' }

describe('JS and Python on one database', () => {
  it('a Python runtime is available, and its SQLite is the one the image uses (3.37 or newer)', () => {
    const v = pythonVersion()
    expect(v).toMatch(/^3\.\d+\.\d+$/)
    const [major, minor] = v.split('.').map(Number)
    expect(major === 3 && minor >= 37).toBe(true)
  })

  it('what JS writes, Python reads (and the schema was applied once)', async () => {
    const file = path.join(tempDir(), 'holojob.db')
    const db = connect(file)
    tx(db, 'write', () => {
      db.prepare('INSERT INTO jobs (job_id, match_key, title, match_score, jobops_score, blocked, row_json, row_version, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)')
        .run(ROW.job_id, ROW.match_key, ROW.title, ROW.match_score, ROW.jobops_score, ROW.blocked, ROW.row_json, 't')
    })
    db.close()
    const out = await runPython(
      'import sys, json, storage\nc = storage.connect(sys.argv[1])\n'
      + 'print(json.dumps([dict(r) for r in c.execute("SELECT job_id, match_key, title, match_score, jobops_score, blocked, is_remote, row_json, rev FROM jobs")]))\n'
      + 'print(c.execute("SELECT count(*) FROM schema_migrations").fetchone()[0])',
      [file],
    )
    expect(out.stderr).toBe('')
    const [rows, migrations] = out.stdout.trim().split('\n')
    expect(JSON.parse(rows)).toEqual([{ ...ROW, is_remote: null, rev: 0 }])
    expect(migrations).toBe(String(loadMigrations().length))
  })

  it('what Python writes, JS reads', async () => {
    const file = path.join(tempDir(), 'holojob.db')
    const out = await runPython(
      'import sys, storage\nc = storage.connect(sys.argv[1])\n'
      + 'with storage.tx(c, "write"):\n'
      + '    c.execute("INSERT INTO jobs (job_id, match_key, title, match_score, jobops_score, blocked, row_json, row_version, updated_at) VALUES (?,?,?,?,?,?,?,1,?)",'
      + ' ("j-ü-1", "mk|1", "Product Manager — Niš", 61.25, 7, 0, \'{"a":[1,2,{"b":null}],"s":"čćž"}\', "t"))\n',
      [file],
    )
    expect(out.stderr).toBe('')
    const db = connect(file)
    try {
      const row = { ...db.prepare('SELECT job_id, match_key, title, match_score, jobops_score, blocked, row_json FROM jobs').get() }
      expect(row).toEqual(ROW)
      expect(db.prepare('SELECT count(*) AS n FROM schema_migrations').get().n).toBe(loadMigrations().length) // each applied once
    } finally { db.close() }
  })

  it('a Python writer and a Node writer at the same time lose no insert and no revision bump', async () => {
    const file = path.join(tempDir(), 'holojob.db')
    const db = connect(file)
    db.prepare("INSERT INTO job_state (match_key, job_id, status) VALUES ('k', 'j', 'new')").run()
    const N = 150
    const python = runPython(
      'import sys, storage\nc = storage.connect(sys.argv[1])\nn = int(sys.argv[2])\n'
      + 'for i in range(n):\n'
      + '    with storage.tx(c, "write"):\n'
      + '        c.execute("INSERT INTO ai_ledger (at, feature, class, cost_usd, outcome, row_json) VALUES (?,?,?,?,?,?)", ("t", "py", "c", 0.5, "ok", "{}"))\n'
      + '    while True:\n'
      + '        rev = c.execute("SELECT rev FROM job_state WHERE match_key = ?", ("k",)).fetchone()[0]\n'
      + '        if storage.update_with_rev(c, "job_state", "match_key", "k", rev, {"status": "saved"}): break\n',
      [file, String(N)],
    )
    for (let i = 0; i < N; i += 1) {
      tx(db, 'write', () => {
        db.prepare("INSERT INTO ai_ledger (at, feature, class, cost_usd, outcome, row_json) VALUES ('t', 'js', 'c', 0.25, 'ok', '{}')").run()
      })
      for (;;) {
        const { rev } = db.prepare("SELECT rev FROM job_state WHERE match_key = 'k'").get()
        if (updateWithRev(db, { table: 'job_state', keyColumn: 'match_key', key: 'k', expectedRev: Number(rev), set: { status: 'rejected' } })) break
      }
    }
    const result = await python
    expect(result.stderr).toBe('')
    expect(result.code).toBe(0)
    try {
      const ledger = db.prepare("SELECT feature, count(*) AS n, sum(cost_usd) AS usd FROM ai_ledger GROUP BY feature ORDER BY feature").all().map((r) => ({ ...r }))
      expect(ledger).toEqual([{ feature: 'js', n: N, usd: N * 0.25 }, { feature: 'py', n: N, usd: N * 0.5 }])
      expect(db.prepare("SELECT rev FROM job_state WHERE match_key = 'k'").get().rev).toBe(2 * N) // every bump counted once
      expect(db.prepare('PRAGMA integrity_check').get().integrity_check).toBe('ok')
    } finally { db.close() }
  }, 60000)
})
