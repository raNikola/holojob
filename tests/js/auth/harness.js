// Shared by the auth tests: a fake request/response pair, a data folder with a migrated database and a pepper, and an account whose password is known.
// The password is hashed once per test file with the production parameters (about 0.3 s); nothing here weakens the hashing.
import path from 'node:path'
import { Readable, Writable } from 'node:stream'
import { finished } from 'node:stream/promises'
import { connect } from '../../../scripts/db/connect.js'
import { closeStoreDbs } from '../../../scripts/db/storage.js'
import { createAuthPepper, getAuthPepper } from '../../../scripts/secret-store.js'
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

let hashed = null
export async function accountHash() {
  createAuthPepper() // the secrets folder of this test process (HOLOJOB_SECRETS_DIR, set in vitest.config.js)
  hashed ??= await hashPassword(PASSWORD, getAuthPepper())
  return hashed
}

/** A migrated database in this test's data folder (and, when `account`, the account). */
export async function setupData({ account = true } = {}) {
  closeStoreDbs()
  connect(path.join(process.env.HOLOJOB_DATA_DIR, 'db', 'holojob.db')).close()
  createAuthPepper()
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
