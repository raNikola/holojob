import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { replaceFileAtomic } from '../../scripts/atomic-file.js'
import { saveProfileToDisk } from '../../scripts/save-profile.js'
import { expectRefusals, forgetRefusals, isRealData, withoutGuard } from './setup/realDataGuard.js'

const REAL_DATA = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../data')
const PROBE = path.join(REAL_DATA, 'profile', '__guard_probe__.json')
const PROBE_DIR = path.join(REAL_DATA, '__guard_probe_dir__')

// If the guard ever fails, these tests must not leave a stray file in the real data/ folder behind. The cleanup cannot use fs (the guard
// refuses it, which is the point), so it uses rm; it only runs for a probe that exists, and then the test has already failed.
const exists = (target) => withoutGuard(() => fs.existsSync(target))
afterEach(() => {
  vi.restoreAllMocks()
  forgetRefusals() // this file provokes refusals on purpose; the guard's own afterEach would count them as a test reaching the real folder
  for (const target of [PROBE, PROBE_DIR]) if (exists(target)) execFileSync('rm', ['-rf', target])
})

describe('no test can change the real data/ folder', () => {
  it('refuses every way of writing, moving, copying or removing there', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-'))
    const source = path.join(tmp, 'source.txt')
    fs.writeFileSync(source, 'x')
    const attempts = {
      writeFileSync: () => fs.writeFileSync(PROBE, 'x'),
      appendFileSync: () => fs.appendFileSync(PROBE, 'x'),
      mkdirSync: () => fs.mkdirSync(PROBE_DIR),
      renameSync: () => fs.renameSync(source, PROBE),
      copyFileSync: () => fs.copyFileSync(source, PROBE),
      createWriteStream: () => fs.createWriteStream(PROBE),
      openSync_w: () => fs.openSync(PROBE, 'w'),
      openSync_wx: () => fs.openSync(PROBE, 'wx'),
      openSync_numeric: () => fs.openSync(PROBE, fs.constants.O_WRONLY | fs.constants.O_CREAT),
      rmSync: () => fs.rmSync(path.join(REAL_DATA, 'profile', 'candidate-profile.json')),
      unlinkSync: () => fs.unlinkSync(path.join(REAL_DATA, 'profile', 'candidate-profile.json')),
      truncateSync: () => fs.truncateSync(path.join(REAL_DATA, 'profile', 'candidate-profile.json'), 0),
      chmodSync: () => fs.chmodSync(path.join(REAL_DATA, 'profile', 'candidate-profile.json'), 0o600),
      symlinkSync: () => fs.symlinkSync(source, PROBE),
    }
    for (const [name, attempt] of Object.entries(attempts)) expect(attempt, name).toThrow(/under the real data\/ folder/)
    expect(exists(PROBE)).toBe(false)
    expect(exists(PROBE_DIR)).toBe(false)
  })

  it('refuses the promise and callback forms, and a relative path or a URL that resolves there', async () => {
    await expect(fs.promises.writeFile(PROBE, 'x')).rejects.toThrow(/real data/)
    await expect(fs.promises.rename(PROBE, PROBE)).rejects.toThrow(/real data/)
    expect(() => fs.writeFile(PROBE, 'x', () => {})).toThrow(/real data/)
    expect(() => fs.writeFileSync(path.relative(process.cwd(), PROBE), 'x')).toThrow(/real data/)
    expect(() => fs.writeFileSync(path.join(REAL_DATA, 'profile', '..', 'profile', '__guard_probe__.json'), 'x')).toThrow(/real data/)
    expect(() => fs.writeFileSync(new URL(`file://${PROBE}`), 'x')).toThrow(/real data/)
    expect(exists(PROBE)).toBe(false)
  })

  it('names the path relative to the repo and never anything else', () => {
    let message = ''
    try { fs.writeFileSync(PROBE, 'CANARY-CONTENT') } catch (e) { message = e.message }
    expect(message).toContain('data/profile/__guard_probe__.json')
    expect(message).not.toContain('CANARY')
  })

  it('refuses every way of reading, listing or looking there too, except the tracked synthetic examples', async () => {
    const profile = path.join(REAL_DATA, 'profile', 'candidate-profile.json')
    const attempts = {
      readFileSync: () => fs.readFileSync(profile),
      readdirSync: () => fs.readdirSync(path.join(REAL_DATA, 'jobs')),
      statSync: () => fs.statSync(profile),
      lstatSync: () => fs.lstatSync(profile),
      existsSync: () => fs.existsSync(PROBE),
      accessSync: () => fs.accessSync(profile),
      createReadStream: () => fs.createReadStream(profile),
      openSync_r: () => fs.openSync(profile, 'r'),
      opendirSync: () => fs.opendirSync(path.join(REAL_DATA, 'jobs')),
      copyFileSync_source: () => fs.copyFileSync(profile, path.join(os.tmpdir(), 'never-written.json')),
      relative: () => fs.readFileSync(path.relative(process.cwd(), profile)),
      production: () => fs.readFileSync('/mnt/storage/apps/holojob/data/jobs/scored_jobs.json'),
    }
    for (const [name, attempt] of Object.entries(attempts)) expect(attempt, name).toThrow(/under the real data\/ folder/)
    await expect(fs.promises.readFile(profile)).rejects.toThrow(/real data/)
    await expect(fs.promises.readdir(path.join(REAL_DATA, 'jobs'))).rejects.toThrow(/real data/)
    expect(fs.readFileSync(path.join(REAL_DATA, 'examples', 'candidate-profile.example.json'), 'utf8')).toContain('basicProfile')
    expect(fs.readdirSync(path.join(REAL_DATA, 'examples')).length).toBeGreaterThan(0)
    expect(() => fs.writeFileSync(path.join(REAL_DATA, 'examples', 'candidate-profile.example.json'), 'x')).toThrow(/real data/) // read-only even there
  })

  it('records every refusal, so code that swallows the exception still fails its test', () => {
    const seen = expectRefusals(() => {
      try { fs.readFileSync(path.join(REAL_DATA, 'profile', 'candidate-profile.json')) } catch { /* what the product code does in many places */ }
      try { fs.writeFileSync(PROBE, 'x') } catch { /* swallowed */ }
    })
    expect(seen).toEqual(['fs.readFileSync data/profile/candidate-profile.json', 'fs.writeFileSync data/profile/__guard_probe__.json'])
  })

  it('a temp directory, or a folder that only starts with "data", is not the real data/', () => {
    expect(() => fs.readFileSync(path.join(REAL_DATA, '..', 'package.json'))).not.toThrow()
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-ok-'))
    fs.writeFileSync(path.join(tmp, 'a.json'), '{}')
    replaceFileAtomic(path.join(tmp, 'b.json'), '{}')
    expect(isRealData(path.join(REAL_DATA, '..', 'data-other', 'x'))).toBe(false)
    expect(isRealData(path.join(os.tmpdir(), 'data', 'x'))).toBe(false)
    expect(isRealData(5)).toBe(false)
    expect(isRealData(REAL_DATA)).toBe(true)
    expect(isRealData('/mnt/storage/apps/holojob/data/jobs')).toBe(true)
  })

  it('every test has its own empty data folder (HOLOJOB_DATA_DIR) that is not the real one', () => {
    const own = process.env.HOLOJOB_DATA_DIR
    expect(own).toBeTruthy()
    expect(isRealData(own)).toBe(false)
    expect(fs.readdirSync(own).sort()).toEqual(['ai', 'analytics', 'applications', 'cache', 'config', 'intelligence', 'jobs', 'profile'])
    expect(fs.readdirSync(path.join(own, 'jobs'))).toEqual([])
    expect(process.env.HOLOJOB_CONFIG_DIR).toBe(path.join(own, 'config'))
    fs.writeFileSync(path.join(own, 'jobs', 'x.json'), '{}') // writable, and gone with the test
  })

  it('a folder of one test is gone and not the next test\'s', () => {
    expect(fs.existsSync(path.join(process.env.HOLOJOB_DATA_DIR, 'jobs', 'x.json'))).toBe(false)
  })

  it('a Python process the test starts is guarded too', () => {
    const python = [path.join(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..'), '.venv/bin/python'), '/usr/bin/python3'].find((p) => withoutGuard(() => fs.existsSync(p)))
    if (!python) return
    const code = `open(${JSON.stringify(path.join(REAL_DATA, 'profile', 'candidate-profile.json'))})`
    const done = spawnSync(python, ['-c', code], { encoding: 'utf8', env: process.env })
    expect(done.status).not.toBe(0)
    expect(done.stderr).toContain('real data folder')
  })

  it('the 2026-11-09 incident cannot happen again: a mocked write plus the atomic rename does not reach the real profile', () => {
    // The old tests stubbed writeFileSync and mkdirSync "to intercept" the write. The temp file was then empty and the rename real.
    vi.spyOn(fs, 'writeFileSync').mockImplementation(() => {})
    vi.spyOn(fs, 'mkdirSync').mockImplementation(() => {})
    expect(() => replaceFileAtomic(PROBE, '{"a":1}', { mode: 0o600 })).toThrow(/real data/)
    vi.stubEnv('DEMO_MODE', '1') // the whole-file route is open in demo mode only
    expect(() => saveProfileToDisk({ basicProfile: {} })).toThrow(/real data|backup before writing/) // the default path is the real profile mirror: refused (now already at the backup's read)
    expect(exists(PROBE)).toBe(false)
  })
})

describe('the guard also covers modules that use named imports from node:fs', () => {
  it('refuses writes made through `import { writeFileSync } from "node:fs"` and `node:fs/promises`', async () => {
    const { writeNamed, renameNamed, writeNamedPromise } = await import('./fixtures/namedFsWriter.js')
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-named-'))
    fs.writeFileSync(path.join(tmp, 's.txt'), 'x')
    expect(() => writeNamed(PROBE)).toThrow(/real data/)
    expect(() => renameNamed(path.join(tmp, 's.txt'), PROBE)).toThrow(/real data/)
    await expect(writeNamedPromise(PROBE)).rejects.toThrow(/real data/)
    expect(exists(PROBE)).toBe(false)
    writeNamed(path.join(tmp, 'ok.txt')) // a temp path still works
    expect(fs.existsSync(path.join(tmp, 'ok.txt'))).toBe(true)
  })
})

describe('the fingerprint guard looks where the owners files are', () => {
  it('watches /mnt/storage/apps/holojob and the data folder named at start, not only this checkout (a worktree has no data/), and never a temp folder', async () => {
    const { realRoots } = await import('./setup/realDataFingerprint.js')
    expect(realRoots({})).toContain('/mnt/storage/apps/holojob')
    expect(realRoots({ HOLOJOB_DATA_DIR: '/home/someone/proj/data' })).toContain('/home/someone/proj')
    expect(realRoots({ HOLOJOB_DATA_DIR: path.join(os.tmpdir(), 'x', 'data') }).some((root) => root.startsWith(os.tmpdir()))).toBe(false)
  })
})

describe('the fingerprint guard (for spawned processes)', () => {
  it('reports added, removed and changed files by name, from stat only, and ignores pipeline files', async () => {
    const { changes, fingerprint } = await import('./setup/realDataFingerprint.js')
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fp-'))
    for (const dir of ['data/profile', 'data/applications/files', 'data/intelligence', 'data/jobs']) fs.mkdirSync(path.join(root, dir), { recursive: true })
    const put = (rel, text) => fs.writeFileSync(path.join(root, rel), text)
    put('data/profile/candidate-profile.json', '{"a":1}')
    put('data/applications/applications.json', '{}')
    put('data/intelligence/candidate-intelligence.json', '{}')
    put('data/jobs/manual_jobs.json', '{}')
    const before = fingerprint(root)
    expect(changes(before, fingerprint(root))).toEqual([])
    await new Promise((resolve) => setTimeout(resolve, 15))
    put('data/profile/candidate-profile.json', '') // the 2026-11-09 incident
    put('data/applications/files/new.pdf', 'x')
    fs.unlinkSync(path.join(root, 'data/intelligence/candidate-intelligence.json'))
    put('data/jobs/manual_jobs.json', '{}') // same size, new mtime: still a write
    put('data/jobs/scored_jobs.json', '{}') // pipeline file: not guarded
    expect(changes(before, fingerprint(root))).toEqual([
      'added: data/applications/files/new.pdf',
      'changed: data/jobs/manual_jobs.json',
      'changed: data/profile/candidate-profile.json',
      'removed: data/intelligence/candidate-intelligence.json',
    ])
  })

  it('guards the same paths as the pytest guard', async () => {
    const { GUARDED_DIRS, GUARDED_FILES } = await import('./setup/realDataFingerprint.js')
    const python = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../python/real_data_guard.py'), 'utf8')
    const list = (name) => [...python.match(new RegExp(`${name} = \\(([^)]*)\\)`))[1].matchAll(/"([^"]+)"/g)].map((m) => m[1])
    expect(GUARDED_DIRS).toEqual(list('GUARDED_DIRS'))
    expect(GUARDED_FILES).toEqual(list('GUARDED_FILES'))
  })
})
