import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { companyKey } from '../../src/modules/watchlist/companyKey.js'

// The star in the Jobs list must find the company the server keeps: the same fixture is read by tests/python/test_watchlist.py.
const FIXTURE = JSON.parse(readFileSync(new URL('../fixtures/company-keys.json', import.meta.url), 'utf-8'))

describe('companyKey', () => {
  it('gives the key python/job_scoring/company_key.py gives, for every name of the shared fixture', () => {
    const wrong = Object.entries(FIXTURE).filter(([name, key]) => companyKey(name) !== key).map(([name, key]) => `${name} -> ${companyKey(name)} (expected ${key})`)
    expect(wrong).toEqual([])
  })
})
