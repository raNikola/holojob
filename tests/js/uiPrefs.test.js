// The Jobs list's filters live on the server: one small private file with a revision, compare-and-set, only the named keys, and never read by an AI payload builder.
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { loadPrefs, savePrefs } from '../../scripts/ui-prefs-store.js'
import { tempDir } from './db/helpers.js'

const root = () => tempDir('prefs-')
const refuses = (fn, status) => { try { fn() } catch (e) { expect(e.status).toBe(status); return e } throw new Error('expected a refusal') }

describe('ui prefs on the server', () => {
  it('saves with the revision seen, refuses a stale write with the current value, and keeps the file private', () => {
    const r = root()
    expect(loadPrefs(r)).toEqual({ rev: 0, prefs: {} })
    expect(savePrefs(r, { prefs: { jobsFilters: { searchText: ['pm'] } }, baseRev: 0 })).toEqual({ rev: 1, prefs: { jobsFilters: { searchText: ['pm'] } } })
    const stale = refuses(() => savePrefs(r, { prefs: { jobsFilters: { searchText: [] } }, baseRev: 0 }), 409)
    expect(stale.extra.current.rev).toBe(1)
    expect(loadPrefs(r).prefs.jobsFilters.searchText).toEqual(['pm'])
    const file = path.join(r, 'data/config/ui-prefs.json')
    expect(fs.statSync(file).mode & 0o777).toBe(0o600)
  })

  it('refuses a key it does not know and a value that is not an object or too large', () => {
    const r = root()
    refuses(() => savePrefs(r, { prefs: { notes: {} }, baseRev: 0 }), 400)
    refuses(() => savePrefs(r, { prefs: { jobsFilters: 'x' }, baseRev: 0 }), 400)
    refuses(() => savePrefs(r, { prefs: { jobsFilters: { a: 'x'.repeat(9000) } }, baseRev: 0 }), 413)
    expect(loadPrefs(r).rev).toBe(0)
  })
})
