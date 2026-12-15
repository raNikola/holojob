// Every writing process records its SQLite library once per process start, not per connect (the WAL-reset guard). Temp databases only.
import path from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { connect } from '../../../scripts/db/connect.js'
import { resetWriterRecord } from '../../../scripts/db/writers.js'
import { tempDir } from './helpers.js'

beforeEach(() => resetWriterRecord())

describe('the writer record', () => {
  it('is one row per runtime, origin and version however many connections are opened, and a read-only open adds none', () => {
    const file = path.join(tempDir(), 'holojob.db')
    for (let i = 0; i < 3; i += 1) connect(file).close()
    connect(file, { readOnly: true }).close()
    const db = connect(file, { readOnly: true })
    const rows = db.prepare('SELECT runtime, origin, sqlite_version, affected, starts FROM db_writers').all()
    db.close()
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ runtime: 'node', affected: 0, starts: 1 })
    expect(rows[0].sqlite_version).toMatch(/^3\.\d+\.\d+$/)
  })
})
