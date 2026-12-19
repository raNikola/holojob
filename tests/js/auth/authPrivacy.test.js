// Privacy of the auth data (docs/plans/auth.md 7, A9): it goes nowhere. No AI payload builder or redaction module can reach it, only the store touches its tables, the backup export
// and the restore of a zip do not carry it, the cookie is masked in text that leaves the server, and nothing here sends anything out.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { maskSecrets } from '../../../scripts/secret-mask.js'
import { isSecretPath } from '../../../scripts/secret-paths.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const files = (dir, test) => fs.readdirSync(path.join(ROOT, dir), { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile() && test(entry.name))
  .map((entry) => path.join(entry.parentPath ?? entry.path, entry.name))
const read = (f) => fs.readFileSync(f, 'utf8')

describe('no AI payload builder can reach the auth data', () => {
  it('no AI, redaction, gate, tailoring or Python module imports scripts/auth, names the tables or the pepper file', () => {
    const builders = [
      ...files('src/modules/ai', (n) => n.endsWith('.js')),
      ...files('scripts', (n) => /^(ai-|run-ai|run-tailor)/.test(n) && n.endsWith('.js')),
      ...files('python', (n) => n.endsWith('.py')).filter((f) => !path.relative(ROOT, f).split(path.sep).includes('storage')),
      path.join(ROOT, 'scripts/api/routes/ai.js'),
    ]
    expect(builders.length).toBeGreaterThan(20)
    const offenders = builders.filter((f) => /auth\/(store|service|password|gate|session)|auth-admin|\baccounts\b|\bauth_events\b|auth\.json|getAuthPepper|HOLOJOB_TRUSTED_PROXIES/.test(read(f))).map((f) => path.relative(ROOT, f))
    expect(offenders).toEqual([])
  })

  it('only the auth store (and the owner-run restore and migration) names the auth tables', () => {
    const sources = [...files('scripts', (n) => n.endsWith('.js')), ...files('python', (n) => n.endsWith('.py')), ...files('src', (n) => /\.jsx?$/.test(n))]
    const hits = sources.filter((f) => /\b(FROM|INTO|UPDATE|JOIN)\s+(accounts|sessions|auth_events)\b|DELETE FROM (accounts|sessions|auth_events)/.test(read(f))).map((f) => path.relative(ROOT, f)).sort()
    expect(hits).toEqual(['python/storage/restore.py', 'scripts/auth/store.js'])
  })

  it('the browser code never reads the session cookie (it is HttpOnly) and keeps nothing of the sign-in', () => {
    const src = files('src', (n) => /\.jsx?$/.test(n)).filter((f) => /auth/i.test(f) || /Security|Login/.test(f))
    expect(src.length).toBeGreaterThan(4)
    for (const f of src) {
      const text = read(f)
      expect(text, f).not.toMatch(/document\.cookie|sessionStorage|localStorage\.setItem|indexedDB/)
    }
  })

  it('the auth code makes no network call of its own', () => {
    for (const f of files('scripts/auth', (n) => n.endsWith('.js')).concat(path.join(ROOT, 'scripts/auth-admin.js'))) {
      expect(read(f), f).not.toMatch(/\bfetch\(|node:https?|XMLHttpRequest|net\.(connect|createConnection|Socket)|\bnew Socket\b/)
    }
  })
})

describe('what leaves the server', () => {
  it('the backup export never walks the database or the secrets folder, and the zip restore refuses them', () => {
    const handler = read(path.join(ROOT, 'scripts/backup-handler.js'))
    const dirs = /const DATA_DIRS = \[([^\]]*)\]/.exec(handler)[1]
    for (const forbidden of ['db', 'secrets', 'config', 'ai', 'backups']) expect(dirs).not.toMatch(new RegExp(`'${forbidden}'`))
    expect(isSecretPath('data/secrets/auth.json')).toBe(true)
    expect(isSecretPath('data/db/holojob.db')).toBe(false) // not a "secret path" by name: it is simply not in the export's folder list above, and a zip entry there is refused by the restore
  })

  it('the zip restore writes nothing outside the data folders the export covers', () => {
    const handler = read(path.join(ROOT, 'scripts/backup-handler.js'))
    expect(handler).toMatch(/isSecretPath\(name\)/)
    expect(handler).toMatch(/if \(!name\.startsWith\('data\/'\)\) continue/)
  })

  it('masks the session cookie and the password field wherever text is masked', () => {
    const token = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abcde'
    expect(maskSecrets(`Cookie: __Host-holojob_session=${token}; theme=dark`)).not.toContain(token)
    expect(maskSecrets(`Set-Cookie: __Host-holojob_session=${token}; HttpOnly`)).not.toContain(token)
    expect(maskSecrets('{"username":"owner","password":"correct horse battery"}')).not.toContain('correct horse battery')
  })
})
