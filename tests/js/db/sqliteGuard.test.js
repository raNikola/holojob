// The WAL-reset version check: the same cases as Python (tests/fixtures/sqlite-wal-reset.json), backport lines included.
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { isAffected } from '../../../scripts/db/sqlite-guard.js'
import { ROOT } from './helpers.js'

const { cases } = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests/fixtures/sqlite-wal-reset.json'), 'utf-8'))

describe('the WAL-reset version check', () => {
  it.each(cases)('%s is affected: %s', (version, affected) => {
    expect(isAffected(version)).toBe(affected)
  })
})
