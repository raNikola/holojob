// What may be served outside /api (docs/plans/auth.md 12.2 item 4): files inside dist only, however the URL is spelled; the dev server's deny list covers every private folder.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { STATIC_HEADERS, resolveStatic } from '../../../scripts/static-files.js'
import { PRIVATE_DEV_PATHS } from '../../../vite.config.js'

let root
let dist
beforeEach(() => {
  root = fs.mkdtempSync(path.join(process.env.HOLOJOB_DATA_DIR || os.tmpdir(), 'static-'))
  dist = path.join(root, 'dist')
  fs.mkdirSync(path.join(dist, 'assets'), { recursive: true })
  fs.writeFileSync(path.join(dist, 'index.html'), '<html></html>')
  fs.writeFileSync(path.join(dist, 'assets', 'app.js'), '//')
  fs.writeFileSync(path.join(dist, '.hidden'), 'x')
  fs.mkdirSync(path.join(root, 'dist-evil'))
  fs.writeFileSync(path.join(root, 'dist-evil', 'secret.txt'), 'secret')
  fs.mkdirSync(path.join(root, 'data'))
  fs.writeFileSync(path.join(root, 'data', 'profile.json'), '{"name":"private"}')
  fs.writeFileSync(path.join(root, 'outside.txt'), 'outside')
  fs.symlinkSync(path.join(root, 'outside.txt'), path.join(dist, 'link.txt'))
  fs.symlinkSync(path.join(root, 'data'), path.join(dist, 'datalink'))
})
afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

describe('resolveStatic', () => {
  it('serves regular files inside dist', () => {
    expect(resolveStatic(dist, '/index.html')).toBe(path.join(dist, 'index.html'))
    expect(resolveStatic(dist, '/assets/app.js')).toBe(path.join(dist, 'assets', 'app.js'))
  })

  it('serves nothing outside dist, whatever the spelling', () => {
    const attempts = [
      '/../dist-evil/secret.txt', '/..%2Fdist-evil%2Fsecret.txt', '/%2e%2e/dist-evil/secret.txt', '/assets/../../dist-evil/secret.txt', '/../data/profile.json', '/..\\data\\profile.json',
      `/${path.join(root, 'data', 'profile.json')}`, '//etc/passwd', '/etc/passwd', '/../outside.txt', '/assets/%2e%2e/%2e%2e/outside.txt', '/..%00/x', '/%', '/%zz',
      '/link.txt', '/datalink/profile.json', '/.hidden', '/assets/.', '/assets', '/', '',
    ]
    for (const url of attempts) expect([url, resolveStatic(dist, url)]).toEqual([url, null])
  })

  it('a sibling folder that merely starts with the same name is not dist', () => {
    expect(resolveStatic(dist, '/../dist-evil/secret.txt')).toBeNull()
  })
})

describe('the shell headers and the dev server', () => {
  it('the app shell is not framed, sniffed or leaked by referrer', () => {
    expect(STATIC_HEADERS).toEqual({ 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY' })
  })

  it('the dev server refuses every private folder of data/, claude-config and .env files', () => {
    // A small glob translation (the dev server uses picomatch, which is not a direct dependency): `**/` any folders, a trailing `/**` anything below, `*` within a name, `{a,b}` either.
    const matches = (pattern, file) => {
      const source = pattern.replace(/[.+^$()|[\]\\]/g, '\\$&').replace(/\{([^}]*)\}/g, (_, alts) => `(?:${alts.replace(/,/g, '|')})`).replace(/\*\*\//g, '\0').replace(/\/\*\*$/, '/\u0001').replace(/\*/g, '[^/]*').replace(/\0/g, '(?:.*/)?').replace(/\u0001/g, '.*')
      return new RegExp(`^(?:.*/)?${source}$`).test(file)
    }
    const denied = (file) => PRIVATE_DEV_PATHS.some((p) => matches(p, file))
    for (const dir of ['profile', 'intelligence', 'applications', 'jobs', 'resumes', 'interviews', 'outreach', 'secrets', 'db', 'backups', 'ai', 'config', 'cache', 'audits', 'analytics']) expect(denied(`/mnt/storage/apps/holojob/data/${dir}/x.json`), dir).toBe(true)
    expect(denied('/mnt/storage/apps/holojob/claude-config/credentials.json')).toBe(true)
    expect(denied('.env')).toBe(true)
    expect(denied('/mnt/storage/apps/holojob/data/examples/example-profile.json')).toBe(false) // the app imports these; they are tracked and synthetic
    expect(denied('/mnt/storage/apps/holojob/src/App.jsx')).toBe(false)
  })
})
