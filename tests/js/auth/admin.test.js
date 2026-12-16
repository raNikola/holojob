// The owner's script (docs/plans/auth.md A7), on a synthetic data folder: create, refuse a second, reset, end sessions, and that the password never goes anywhere it should not.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { run } from '../../../scripts/auth-admin.js'
import { handleApiRoutes } from '../../../scripts/api-handler.js'
import { verifyPassword } from '../../../scripts/auth/password.js'
import { loginThrottle } from '../../../scripts/auth/throttle.js'
import { authDb, getAccount, hashToken, insertSession, listSessions, newToken } from '../../../scripts/auth/store.js'
import { connect } from '../../../scripts/db/connect.js'
import { closeStoreDbs } from '../../../scripts/db/storage.js'
import { getAuthPepper } from '../../../scripts/secret-store.js'
import { call, cookieOf, ownSecretsDir } from './harness.js'

const PASSWORD = 'first long passphrase'
const NEXT = 'second long passphrase'
let out
let err
const io = (passwords, line = 'owner') => {
  const queue = [...passwords]
  return { readPassword: async () => queue.shift(), readLine: async () => line, out: (t) => out.push(t), err: (t) => err.push(t) }
}
const dbFile = () => path.join(process.env.HOLOJOB_DATA_DIR, 'db', 'holojob.db')
beforeEach(() => { out = []; err = []; closeStoreDbs(); loginThrottle.reset(); ownSecretsDir({ pepper: false }) }) // no pepper yet: the script makes it
afterEach(() => closeStoreDbs())

function everyFileUnder(dir) {
  const found = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name)
    if (entry.isDirectory()) found.push(...everyFileUnder(p))
    else found.push(p)
  }
  return found
}

describe('create-account', () => {
  it('makes the one account in a database that does not exist yet, with a pepper, and the password works at the door', async () => {
    expect(await run(['create-account', '--username', 'Owner'], io([PASSWORD, PASSWORD]))).toBe(0)
    expect(getAccount().username).toBe('owner')
    expect(getAuthPepper()).not.toBeNull()
    expect(await verifyPassword(PASSWORD, getAccount().passwordHash, getAuthPepper())).toBe(true)
    const login = await call(handleApiRoutes, 'POST', '/api/auth/login', { body: { username: 'owner', password: PASSWORD }, headers: { origin: 'http://localhost', 'sec-fetch-site': 'same-origin' } })
    expect(login.status).toBe(200)
    expect(cookieOf(login)).toMatch(/^__Host-holojob_session=/)
  })

  it('refuses a second account, a weak or mismatched password, and a bad username, and changes nothing', async () => {
    expect(await run(['create-account', '--username', 'owner'], io(['short', 'short']))).toBe(1)
    expect(await run(['create-account', '--username', 'owner'], io([PASSWORD, `${PASSWORD} x`]))).toBe(1)
    expect(await run(['create-account', '--username', 'bad name!'], io([PASSWORD, PASSWORD]))).toBe(1)
    expect(getAccount()).toBeNull()
    expect(await run(['create-account', '--username', 'owner'], io([PASSWORD, PASSWORD]))).toBe(0)
    const before = getAccount().passwordHash
    expect(await run(['create-account', '--username', 'other'], io([NEXT, NEXT]))).toBe(1)
    expect(err.join('\n')).toMatch(/exists already/)
    expect(getAccount()).toMatchObject({ username: 'owner', passwordHash: before })
  })

  it('refuses an existing database that is not current, and says to migrate (Node never migrates)', async () => {
    connect(dbFile()).close()
    authDb().prepare('DELETE FROM schema_migrations WHERE version = 9').run()
    closeStoreDbs()
    expect(await run(['create-account', '--username', 'owner'], io([PASSWORD, PASSWORD]))).toBe(1)
    expect(err.join('\n')).toMatch(/migrate_sqlite/)
  })
})

describe('reset-password, revoke-sessions, list-sessions, status', () => {
  beforeEach(async () => { await run(['create-account', '--username', 'owner'], io([PASSWORD, PASSWORD])); out.length = 0; err.length = 0 })
  const session = () => { const token = newToken(); insertSession({ tokenHash: hashToken(token), device: 'Firefox on Linux' }); return token }

  it('reset sets the new password and ends every session; the old password stops working', async () => {
    session(); session()
    expect(await run(['reset-password'], io([NEXT, NEXT]))).toBe(0)
    expect(listSessions()).toEqual([])
    expect(await verifyPassword(NEXT, getAccount().passwordHash, getAuthPepper())).toBe(true)
    expect(await verifyPassword(PASSWORD, getAccount().passwordHash, getAuthPepper())).toBe(false)
    expect(authDb().prepare("SELECT COUNT(*) AS n FROM auth_events WHERE kind = 'password_reset'").get().n).toBe(1)
  })

  it('reset with a lost pepper file makes a new one and the new password works', async () => {
    fs.rmSync(path.join(process.env.HOLOJOB_SECRETS_DIR, 'auth.json'))
    expect(getAuthPepper()).toBeNull()
    expect(await run(['reset-password'], io([NEXT, NEXT]))).toBe(0)
    expect(await verifyPassword(NEXT, getAccount().passwordHash, getAuthPepper())).toBe(true)
  })

  it('revoke-sessions ends them all (a lost phone), list-sessions shows labels only, status prints counts', async () => {
    session(); session()
    expect(await run(['list-sessions'], io([]))).toBe(0)
    expect(out.join('\n')).toMatch(/Firefox on Linux/)
    expect(out.join('\n')).not.toMatch(/[A-Za-z0-9_-]{43}|[0-9a-f]{64}/)
    out.length = 0
    expect(await run(['revoke-sessions'], io([]))).toBe(0)
    expect(out.join('\n')).toMatch(/ended 2/)
    expect(listSessions()).toEqual([])
    out.length = 0
    await run(['status'], io([]))
    expect(out.join('\n')).toBe('account: yes; live sessions: 0; pepper: present')
  })

  it('reset needs an account', async () => {
    closeStoreDbs()
    authDb().prepare('DELETE FROM accounts').run()
    expect(await run(['reset-password'], io([NEXT, NEXT]))).toBe(1)
  })
})

describe('the password goes nowhere', () => {
  it('is not in any output, in any file under the data folder or the secrets folder, nor in the environment or argv of the run', async () => {
    const argvBefore = [...process.argv]
    await run(['create-account', '--username', 'owner'], io([PASSWORD, PASSWORD]))
    await run(['reset-password'], io([NEXT, NEXT]))
    closeStoreDbs()
    expect([...out, ...err].join('\n')).not.toContain(PASSWORD)
    expect([...out, ...err].join('\n')).not.toContain(NEXT)
    expect(process.argv).toEqual(argvBefore)
    expect(Object.values(process.env).some((v) => v?.includes(PASSWORD) || v?.includes(NEXT))).toBe(false)
    for (const dir of [process.env.HOLOJOB_DATA_DIR, process.env.HOLOJOB_SECRETS_DIR]) {
      for (const file of everyFileUnder(dir)) {
        const bytes = fs.readFileSync(file)
        expect(bytes.includes(Buffer.from(PASSWORD)), file).toBe(false)
        expect(bytes.includes(Buffer.from(NEXT)), file).toBe(false)
      }
    }
    expect(fs.statSync(path.join(process.env.HOLOJOB_SECRETS_DIR, 'auth.json')).mode & 0o777).toBe(0o600)
    expect(fs.statSync(process.env.HOLOJOB_SECRETS_DIR).mode & 0o777).toBe(0o700)
    expect(fs.statSync(dbFile()).mode & 0o777).toBe(0o600)
  })

  it('the real script refuses to run without a terminal (no password from a pipe, an argument or the environment)', () => {
    const script = path.join(import.meta.dirname, '../../../scripts/auth-admin.js')
    const r = spawnSync(process.execPath, [script, 'create-account', '--username', 'owner'], { input: `${PASSWORD}\n${PASSWORD}\n`, encoding: 'utf8', env: { ...process.env, HOLOJOB_PASSWORD: PASSWORD } })
    expect(r.status).not.toBe(0)
    expect(`${r.stdout}${r.stderr}`).toMatch(/needs a terminal/)
    expect(`${r.stdout}${r.stderr}`).not.toContain(PASSWORD)
    expect(fs.existsSync(dbFile()) && getAccount()).toBeFalsy()
  })

  it('an unknown command prints usage and exits 2', async () => {
    expect(await run(['make-me-admin'], io([]))).toBe(2)
  })
})
