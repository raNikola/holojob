// Shared by the auth tests: a fake request/response pair, a data folder with a migrated database and a pepper, and an account whose password is known.
// The password is hashed once per test file with the production parameters (about 0.3 s); nothing here weakens the hashing.
import fs from 'node:fs'
import path from 'node:path'
import { Readable, Writable } from 'node:stream'
import { finished } from 'node:stream/promises'
import { connect } from '../../../scripts/db/connect.js'
import { closeStoreDbs } from '../../../scripts/db/storage.js'
import { createAccount } from '../../../scripts/auth/store.js'
import { hashPassword } from '../../../scripts/auth/password.js'

export const PASSWORD = 'correct horse battery staple'
export const USERNAME = 'owner'

class FakeRes extends Writable {
  constructor() { super(); this.statusCode = 200; this.headers = {}; this.chunks = [] }
  setHeader(name, value) { this.headers[name.toLowerCase()] = value }
  getHeader(name) { return this.headers[name.toLowerCase()] }
  get writableEnded() { return this.writableFinished || this.ended === true }
  _write(chunk, enc, cb) { this.chunks.push(Buffer.from(chunk)); cb() }
  end(...args) { this.ended = true; return super.end(...args) }
  get text() { return Buffer.concat(this.chunks).toString('utf-8') }
}

// The test files run side by side and the secrets folder of the vitest config is one for all of them, so each test gets a secrets folder of its own (inside its own data folder), holding a pepper
// that is the same for every test: the password is then hashed once per file.
const PEPPER_HEX = '0a'.repeat(32)
export function ownSecretsDir({ pepper = true } = {}) {
  const dir = fs.mkdtempSync(path.join(process.env.HOLOJOB_DATA_DIR, 'secrets-'))
  fs.chmodSync(dir, 0o700)
  process.env.HOLOJOB_SECRETS_DIR = dir
  if (pepper) fs.writeFileSync(path.join(dir, 'auth.json'), JSON.stringify({ pepper: PEPPER_HEX, setAt: 'test' }), { mode: 0o600 })
  return dir
}

let hashed = null
export async function accountHash() {
  hashed ??= await hashPassword(PASSWORD, Buffer.from(PEPPER_HEX, 'hex'))
  return hashed
}

/** A migrated database in this test's data folder (and, when `account`, the account). */
export async function setupData({ account = true } = {}) {
  closeStoreDbs()
  ownSecretsDir()
  connect(path.join(process.env.HOLOJOB_DATA_DIR, 'db', 'holojob.db')).close()
  if (account) createAccount({ username: USERNAME, passwordHash: await accountHash() })
}

/** One request through `handler` (handleApiRoutes by default). `peer` is the socket address, `https` adds the proxy's header (the peer must be a trusted proxy). */
export async function call(handler, method, url, { body, raw, headers = {}, peer = '127.0.0.1', host = 'localhost', cookie, https = false, ip } = {}) {
  const bytes = raw !== undefined ? Buffer.from(raw) : body === undefined ? null : Buffer.from(JSON.stringify(body))
  const h = { host, 'content-type': 'application/json', ...(https ? { 'x-forwarded-proto': 'https' } : {}), ...(ip ? { 'x-forwarded-for': ip } : {}), ...headers }
  if (cookie) h.cookie = cookie
  const req = Object.assign(Readable.from(bytes ? [bytes] : []), { method, url, socket: { remoteAddress: peer, destroySoon() {} }, headers: h })
  const res = new FakeRes()
  const handled = await handler(req, res)
  if (!res.writableEnded && handled) await finished(res).catch(() => {})
  let data = null
  try { data = res.text ? JSON.parse(res.text) : null } catch { data = res.text }
  return { handled, status: res.statusCode, data, headers: res.headers, text: res.text, req }
}

/** The `name=value` part of a Set-Cookie header. */
export const cookieOf = (response) => String(response.headers['set-cookie'] ?? '').split(';')[0]
