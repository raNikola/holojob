// The two JSON files are a projection written only by the candidate store. Outside demo mode every other way to put the browser's copy there is closed, whatever the storage flag
// says (a flag that cannot be read must not open them): the whole-file save routes answer 409 and the run requests' copies are not written.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { saveProfileToDisk } from '../../scripts/save-profile.js'
import { saveIntelligenceToDisk } from '../../scripts/save-intelligence.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
afterEach(() => vi.unstubAllEnvs())

describe('the browser cannot write the projection files outside demo mode', () => {
  it.each([['profile', saveProfileToDisk], ['intelligence', saveIntelligenceToDisk]])('the %s whole-file save is refused with 409 server_master and touches no file', (_name, save) => {
    vi.stubEnv('DEMO_MODE', '')
    const writes = vi.spyOn(fs, 'writeFileSync')
    expect(() => save({ meta: {} })).toThrow(expect.objectContaining({ status: 409, code: 'server_master' }))
    expect(writes).not.toHaveBeenCalled()
    writes.mockRestore()
  })

  it('discovery, tailor and Re-scrape take the browser copies in demo mode only (not by the flag)', () => {
    for (const file of ['run-discovery.js', 'run-tailor.js', 'run-rescrape.js']) {
      const text = fs.readFileSync(path.join(ROOT, 'scripts', file), 'utf8')
      expect(text, file).toMatch(/const serverMaster = !demoModeOn\(\)/)
      expect(text, file).not.toMatch(/serverMaster = candidateEnabled/)
    }
  })
})
