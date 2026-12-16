// Authentication (docs/plans/auth.md 4.2 to 4.5, 4.7): login, logout, change password, session management, the HTTPS rule, throttling, CSRF, several devices, and that nothing secret leaks.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { handleApiRoutes } from '../../../scripts/api-handler.js'
import { COOKIE_NAME } from '../../../scripts/auth/service.js'
import { authDb, getAccount } from '../../../scripts/auth/store.js'
import { scryptLoad, parseHash, hashPassword } from '../../../scripts/auth/password.js'
import { loginThrottle } from '../../../scripts/auth/throttle.js'
import { getAuthPepper } from '../../../scripts/secret-store.js'
import { closeStoreDbs } from '../../../scripts/db/storage.js'
import { PASSWORD, USERNAME, call, cookieOf, setupData } from './harness.js'

const write = (extra = {}) => ({ origin: 'http://localhost', 'sec-fetch-site': 'same-origin', ...extra })
const api = (method, url, opts = {}) => call(handleApiRoutes, method, url, { ...opts, headers: write(opts.headers) })
const login = (body = { username: USERNAME, password: PASSWORD }, opts = {}) => api('POST', '/api/auth/login', { body, ...opts })
const signIn = async (opts = {}) => cookieOf(await login(undefined, opts))
const status = (cookie) => api('GET', '/api/auth/status', { cookie })

beforeEach(async () => { loginThrottle.reset(); await setupData() })
afterEach(() => { closeStoreDbs(); vi.restoreAllMocks() })

describe('login', () => {
  it('signs in with the right password and sets one hardened cookie', async () => {
    const r = await login()
    expect(r.status).toBe(200)
    expect(r.data).toEqual({ ok: true })
    const header = String(r.headers['set-cookie'])
    expect(header).toMatch(new RegExp(`^${COOKIE_NAME}=[A-Za-z0-9_-]{43};`))
    for (const flag of ['HttpOnly', 'Secure', 'SameSite=Strict', 'Path=/', 'Max-Age=2592000']) expect(header).toContain(flag)
    expect(header).not.toMatch(/Domain=/i)
    expect((await status(cookieOf(r))).data).toEqual({ setup: false, authenticated: true })
    expect((await api('GET', '/api/config', { cookie: cookieOf(r) })).status).toBe(200)
  })

  it('a wrong password, an unknown user and a wrong shape answer the same 401, with no cookie', async () => {
    const answers = []
    for (const body of [{ username: USERNAME, password: 'wrong password here' }, { username: 'nobody', password: PASSWORD }, { username: USERNAME }, { username: 5, password: [] }, {}]) {
      const r = await login(body)
      answers.push([r.status, r.data, r.headers['set-cookie']])
    }
    for (const a of answers) expect(a).toEqual([401, { error: 'invalid_credentials' }, undefined])
  })

  it('takes the user name without regard to case and spaces', async () => {
    expect((await login({ username: '  OWNER ', password: PASSWORD })).status).toBe(200)
  })

  it('with no account it answers setup_required and makes none', async () => {
    closeStoreDbs()
    const fs = await import('node:fs')
    const path = await import('node:path')
    process.env.HOLOJOB_DATA_DIR = fs.mkdtempSync(path.join(process.env.HOLOJOB_DATA_DIR, 'empty-'))
    await setupData({ account: false })
    const r = await login()
    expect(r).toMatchObject({ status: 401, data: { error: 'setup_required' } })
    expect(getAccount()).toBeNull()
  })

  it('stores only a hash of the token, never the token or the password', async () => {
    const r = await login()
    const token = cookieOf(r).split('=')[1]
    const dump = JSON.stringify([authDb().prepare('SELECT * FROM sessions').all(), authDb().prepare('SELECT * FROM accounts').all(), authDb().prepare('SELECT * FROM auth_events').all()])
    expect(dump).not.toContain(token)
    expect(dump).not.toContain(PASSWORD)
    expect(authDb().prepare('SELECT token_hash FROM sessions').get().token_hash).toMatch(/^[0-9a-f]{64}$/)
  })

  it('upgrades a weaker stored hash to the current cost on a successful login', async () => {
    const weak = await hashPassword(PASSWORD, getAuthPepper(), { N: 1024, r: 8, p: 1 })
    authDb().prepare('UPDATE accounts SET password_hash = ?').run(weak)
    expect((await login()).status).toBe(200)
    expect(parseHash(getAccount().passwordHash).N).toBe(2 ** 17)
    expect((await login()).status).toBe(200)
  })
})

describe('HTTPS is mandatory (owner answer)', () => {
  it('refuses a login over plain HTTP to a named host, whoever sends it, and does no hashing', async () => {
    const r = await login(undefined, { host: 'holojob.example', headers: write({ origin: 'http://holojob.example' }), peer: '192.168.1.50' })
    expect(r).toMatchObject({ status: 403, data: { error: 'https_required' } })
    expect(r.headers['set-cookie']).toBeUndefined()
    expect(scryptLoad().running).toBe(0)
  })
  it('a LAN device claiming X-Forwarded-Proto: https is still refused', async () => {
    const r = await login(undefined, { host: 'holojob.example', headers: write({ origin: 'https://holojob.example' }), peer: '192.168.1.50', https: true })
    expect(r.status).toBe(403)
  })
  it('accepts it through the trusted proxy with HTTPS, and a direct localhost connection', async () => {
    expect((await login(undefined, { host: 'holojob.example', headers: write({ origin: 'https://holojob.example' }), https: true })).status).toBe(200)
    expect((await login()).status).toBe(200)
  })
})

describe('throttling by the real client address', () => {
  it('refuses the sixth attempt from one client with Retry-After, even with the right password, and costs no hashing', async () => {
    const behind = (ip) => ({ host: 'holojob.example', headers: write({ origin: 'https://holojob.example' }), https: true, ip })
    for (let i = 0; i < 5; i += 1) expect((await login({ username: USERNAME, password: 'wrong password here' }, behind('203.0.113.9'))).status).toBe(401)
    const blocked = await login(undefined, behind('203.0.113.9'))
    expect(blocked.status).toBe(429)
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThanOrEqual(1)
    // another client behind the same proxy is not affected: the proxy is not "one client"
    expect((await login(undefined, behind('198.51.100.4'))).status).toBe(200)
  })

  it('a sign-in that is already open keeps working while new logins wait', async () => {
    const cookie = await signIn()
    for (let i = 0; i < 6; i += 1) await login({ username: USERNAME, password: 'wrong password here' })
    expect((await login()).status).toBe(429)
    expect((await api('GET', '/api/config', { cookie })).status).toBe(200)
  })

  it('a flood of parallel logins never runs more than one scrypt and ends in 401, 429 or 503 only', async () => {
    let peak = 0
    const watcher = setInterval(() => { peak = Math.max(peak, scryptLoad().running) }, 1)
    const results = await Promise.all(Array.from({ length: 40 }, (_, i) => login({ username: USERNAME, password: `wrong password ${i}` }, { host: 'holojob.example', headers: write({ origin: 'https://holojob.example' }), https: true, ip: `203.0.113.${i + 1}` })))
    clearInterval(watcher)
    expect(peak).toBeLessThanOrEqual(1)
    const seen = new Set(results.map((r) => r.status))
    for (const s of seen) expect([401, 429, 503]).toContain(s)
    expect(seen.has(503) || seen.has(429)).toBe(true)
    expect(scryptLoad()).toEqual({ running: 0, waiting: 0 })
  }, 60000)

  it('refuses oversize and wrong-type bodies before any hashing', async () => {
    expect((await login({ username: USERNAME, password: 'x'.repeat(10000) })).status).toBe(413)
    expect((await call(handleApiRoutes, 'POST', '/api/auth/login', { raw: 'username=a', headers: write({ 'content-type': 'text/plain' }) })).status).toBe(415)
    expect(scryptLoad().running).toBe(0)
  })
})

describe('logout', () => {
  it('ends the session, clears the cookie, and a second logout is still fine', async () => {
    const cookie = await signIn()
    const out = await api('POST', '/api/auth/logout', { cookie, body: {} })
    expect(out.status).toBe(200)
    expect(String(out.headers['set-cookie'])).toMatch(/Max-Age=0/)
    expect((await api('GET', '/api/config', { cookie })).status).toBe(401)
    expect((await api('POST', '/api/auth/logout', { cookie, body: {} })).status).toBe(200)
    expect((await api('POST', '/api/auth/logout', { body: {} })).status).toBe(200)
  })
})

describe('change password', () => {
  const change = (cookie, current, next) => api('POST', '/api/auth/password', { cookie, body: { current, next } })
  const NEXT = 'a brand new passphrase'

  it('needs the current password, counts a wrong one against the throttle, and refuses a weak new one', async () => {
    const cookie = await signIn()
    expect((await change(cookie, 'not the password', NEXT)).status).toBe(403)
    expect((await change(cookie, PASSWORD, 'short')).data).toMatchObject({ error: 'weak_password' })
    expect((await change(undefined, PASSWORD, NEXT)).status).toBe(401)
    expect((await login()).status).toBe(200) // nothing changed
  })

  it('changes it, ends every other session and the old token, and hands back a new cookie', async () => {
    const mine = await signIn()
    const other = await signIn()
    const r = await change(mine, PASSWORD, NEXT)
    expect(r.status).toBe(200)
    const fresh = cookieOf(r)
    expect(fresh).not.toBe(mine)
    expect((await api('GET', '/api/config', { cookie: fresh })).status).toBe(200)
    expect((await api('GET', '/api/config', { cookie: mine })).status).toBe(401)
    expect((await api('GET', '/api/config', { cookie: other })).status).toBe(401)
    expect((await login()).status).toBe(401) // the old password no longer works
    expect((await login({ username: USERNAME, password: NEXT })).status).toBe(200)
    expect(authDb().prepare("SELECT COUNT(*) AS n FROM auth_events WHERE kind = 'password_changed'").get().n).toBe(1)
  })
})

describe('ending other devices (a lost phone)', () => {
  it('lists the sessions with a device label and marks this one', async () => {
    const phone = await signIn()
    const laptop = cookieOf(await login(undefined, { headers: write({ 'user-agent': 'Mozilla/5.0 (X11; Linux x86_64; rv:130.0) Gecko/20100101 Firefox/130.0' }) }))
    const r = await api('GET', '/api/auth/session', { cookie: laptop })
    expect(r.data.sessions).toHaveLength(2)
    expect(r.data.sessions.filter((s) => s.current)).toHaveLength(1)
    expect(r.data.sessions.map((s) => s.device)).toContain('Firefox on Linux')
    expect(JSON.stringify(r.data)).not.toMatch(/token|hash|[A-Za-z0-9_-]{43}/)
    expect((await api('GET', '/api/config', { cookie: phone })).status).toBe(200)
  })

  it('"sign out other devices" ends all but this one', async () => {
    const phone = await signIn()
    const tablet = await signIn()
    const laptop = await signIn()
    const r = await api('POST', '/api/auth/sessions/revoke', { cookie: laptop, body: { others: true } })
    expect(r.data).toEqual({ ok: true, ended: 2 })
    expect((await api('GET', '/api/config', { cookie: phone })).status).toBe(401)
    expect((await api('GET', '/api/config', { cookie: tablet })).status).toBe(401)
    expect((await api('GET', '/api/config', { cookie: laptop })).status).toBe(200)
  })

  it('ends one by id, and ending this one is a logout', async () => {
    const phone = await signIn()
    const laptop = await signIn()
    const list = (await api('GET', '/api/auth/session', { cookie: laptop })).data.sessions
    const phoneId = list.find((s) => !s.current).id
    expect((await api('POST', '/api/auth/sessions/revoke', { cookie: laptop, body: { id: phoneId } })).data.ended).toBe(1)
    expect((await api('GET', '/api/config', { cookie: phone })).status).toBe(401)
    const self = list.find((s) => s.current).id
    const out = await api('POST', '/api/auth/sessions/revoke', { cookie: laptop, body: { id: self } })
    expect(String(out.headers['set-cookie'])).toMatch(/Max-Age=0/)
    expect((await api('GET', '/api/config', { cookie: laptop })).status).toBe(401)
  })

  it('keeps at most 10 live sessions: the eleventh ends the oldest', async () => {
    const first = await signIn()
    for (let i = 0; i < 10; i += 1) await signIn()
    expect(authDb().prepare('SELECT COUNT(*) AS n FROM sessions WHERE revoked_at IS NULL').get().n).toBe(10)
    expect((await api('GET', '/api/config', { cookie: first })).status).toBe(401)
  }, 30000)
})

describe('several devices, the same data', () => {
  it('nothing in the data layer is per device: no table but the auth ones knows a session or an account', () => {
    const tables = authDb().prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name).filter((n) => !['accounts', 'sessions', 'auth_events'].includes(n))
    for (const table of tables) {
      const columns = authDb().prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name)
      expect(columns.filter((c) => /session|account|user_?id|device/i.test(c)), table).toEqual([])
    }
  })

  it('two signed-in devices see the same account state, each marking itself as the current one', async () => {
    const phone = await signIn()
    const laptop = await signIn()
    const strip = (r) => r.data.sessions.map(({ current, ...rest }) => rest)
    const a = await api('GET', '/api/auth/session', { cookie: phone })
    const b = await api('GET', '/api/auth/session', { cookie: laptop })
    expect(strip(a)).toEqual(strip(b))
    expect(a.data.sessions.find((s) => s.current).id).not.toBe(b.data.sessions.find((s) => s.current).id)
  })
})

describe('CSRF', () => {
  it('a write that carries the session cookie needs an allowed Origin or Sec-Fetch-Site: same-origin', async () => {
    const cookie = await signIn()
    const bare = (headers) => call(handleApiRoutes, 'POST', '/api/auth/logout', { cookie, body: {}, headers })
    expect((await bare({})).status).toBe(403)
    expect((await bare({ 'sec-fetch-site': 'cross-site' })).status).toBe(403)
    expect((await bare({ 'sec-fetch-site': 'same-site' })).status).toBe(403)
    expect((await bare({ origin: 'https://evil.example' })).status).toBe(403)
    expect((await bare({ origin: 'null' })).status).toBe(403)
    expect((await api('GET', '/api/config', { cookie })).status).toBe(200) // reads are not writes
    expect((await bare({ 'sec-fetch-site': 'same-origin' })).status).toBe(200)
  })
})

describe('nothing secret leaks', () => {
  it('the password, the token, the hash and the pepper appear in no answer body, log line or event', async () => {
    const lines = []
    for (const level of ['log', 'info', 'warn', 'error', 'debug']) vi.spyOn(console, level).mockImplementation((...args) => lines.push(args.map(String).join(' ')))
    const bodies = []
    const cookie = await signIn()
    const token = cookie.split('=')[1]
    for (const r of [
      await login({ username: USERNAME, password: 'wrong password here' }), await status(cookie), await api('GET', '/api/auth/session', { cookie }),
      await api('POST', '/api/auth/password', { cookie, body: { current: 'wrong password here', next: 'another long passphrase' } }),
      await login(undefined, { host: 'holojob.example', headers: write({ origin: 'http://holojob.example' }), peer: '192.168.1.50' }),
    ]) bodies.push(r.text, JSON.stringify(r.headers))
    const hash = getAccount().passwordHash
    const pepper = getAuthPepper().toString('hex')
    const everything = [...bodies, ...lines, JSON.stringify(authDb().prepare('SELECT * FROM auth_events').all())].join('\n')
    for (const secret of [PASSWORD, 'wrong password here', 'another long passphrase', hash, hash.split('$')[5], pepper]) expect(everything).not.toContain(secret)
    expect(bodies.filter((b) => b.includes(token))).toEqual([]) // the token is only ever in a Set-Cookie of the login that made it
  })
})
