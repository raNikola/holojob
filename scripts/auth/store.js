/**
 * The auth tables (db/migrations/0009_auth.sql): the one account, its sessions and the event log. The only module that reads or writes them (tests/js/auth/authPrivacy.test.js).
 * Everything is synchronous and short (one transaction each). Times are ISO strings from the injected clock.
 *
 * Node never migrates: a database that is missing or older than this code makes `authDb()` throw AuthUnavailable, and the gate answers 503 for private routes (fail closed).
 */
import crypto from 'node:crypto'
import { dataDir } from '../data-dir.js'
import { BusyError } from '../db/driver.js'

export { BusyError } // the one place the auth code gets the driver's busy error from
import { openStoreDb, StorageNotReady } from '../db/storage.js'
import { tx } from '../db/tx.js'

export class AuthUnavailable extends Error {
  constructor(message = 'the account store is not available') {
    super(message)
    this.name = 'AuthUnavailable'
  }
}

export const IDLE_MS = 14 * 24 * 60 * 60 * 1000
export const ABSOLUTE_MS = 30 * 24 * 60 * 60 * 1000
export const MAX_SESSIONS = 10
export const TOUCH_EVERY_MS = 60 * 1000
const MAX_EVENTS = 500

export const hashToken = (token) => crypto.createHash('sha256').update(token).digest('hex')
export const newToken = () => crypto.randomBytes(32).toString('base64url')
export const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/
const iso = (ms) => new Date(ms).toISOString()

export function authDb() {
  try {
    return openStoreDb(dataDir())
  } catch (err) {
    if (err instanceof StorageNotReady) throw new AuthUnavailable()
    if (err instanceof BusyError) throw new AuthUnavailable('the account store is busy')
    throw new AuthUnavailable()
  }
}

/** The account row ({ username, passwordHash, changedAt }) or null. */
export function getAccount(db = authDb()) {
  const row = db.prepare('SELECT username, password_hash, password_changed_at, created_at FROM accounts WHERE id = 1').get()
  return row ? { username: row.username, passwordHash: row.password_hash, changedAt: row.password_changed_at, createdAt: row.created_at } : null
}

function addEvent(db, kind, sessionId, at) {
  db.prepare('INSERT INTO auth_events (at, kind, session_id) VALUES (?, ?, ?)').run(at, kind, sessionId ?? null)
  db.prepare('DELETE FROM auth_events WHERE id <= (SELECT MAX(id) FROM auth_events) - ?').run(MAX_EVENTS)
}
export function recordEvent(kind, sessionId, { now = Date.now(), db = authDb() } = {}) {
  tx(db, 'write', () => addEvent(db, kind, sessionId, iso(now)))
}

/** The owner script only. Throws a plain Error when an account exists already. */
export function createAccount({ username, passwordHash, now = Date.now(), db = authDb() }) {
  tx(db, 'write', () => {
    if (db.prepare('SELECT 1 FROM accounts WHERE id = 1').get()) throw new Error('an account exists already')
    db.prepare('INSERT INTO accounts (id, username, password_hash, password_changed_at, created_at) VALUES (1, ?, ?, ?, ?)').run(username, passwordHash, iso(now), iso(now))
    addEvent(db, 'account_created', null, iso(now))
  })
}

/** Sets a new hash. `revoke`: 'others' keeps session `keepId`, 'all' ends every session. `kind` is the event to record. */
export function setPasswordHash({ passwordHash, revoke, keepId = null, kind = 'password_changed', now = Date.now(), db = authDb() }) {
  return tx(db, 'write', () => {
    const at = iso(now)
    const done = db.prepare('UPDATE accounts SET password_hash = ?, password_changed_at = ? WHERE id = 1').run(passwordHash, at)
    if (!done.changes) throw new Error('no account')
    const ended = revokeWhere(db, revoke === 'all' ? '1 = 1' : 'id <> ?', revoke === 'all' ? [] : [keepId ?? -1], 'password_changed', at)
    addEvent(db, kind, keepId, at)
    return ended
  })
}
/** Only the hash (a rehash at login: same password, stronger parameters). Not an event. */
export function replaceHashOnly(passwordHash, { db = authDb() } = {}) {
  tx(db, 'write', () => db.prepare('UPDATE accounts SET password_hash = ? WHERE id = 1').run(passwordHash))
}

function revokeWhere(db, where, params, reason, at) {
  return db.prepare(`UPDATE sessions SET revoked_at = ?, revoked_reason = ? WHERE revoked_at IS NULL AND (${where})`).run(at, reason, ...params).changes
}

/** A new session; the 11th active one ends the oldest. Returns { id }. */
export function insertSession({ tokenHash, device, now = Date.now(), db = authDb() }) {
  return tx(db, 'write', () => {
    const at = iso(now)
    const active = db.prepare('SELECT id FROM sessions WHERE revoked_at IS NULL AND expires_at > ? AND idle_expires_at > ? ORDER BY last_seen_at ASC, id ASC').all(at, at)
    for (const old of active.slice(0, Math.max(0, active.length - (MAX_SESSIONS - 1)))) revokeWhere(db, 'id = ?', [old.id], 'revoked', at)
    const row = db.prepare('INSERT INTO sessions (token_hash, created_at, last_seen_at, idle_expires_at, expires_at, device) VALUES (?, ?, ?, ?, ?, ?)')
      .run(tokenHash, at, at, iso(now + IDLE_MS), iso(now + ABSOLUTE_MS), device)
    addEvent(db, 'login_ok', Number(row.lastInsertRowid), at)
    return { id: Number(row.lastInsertRowid) }
  })
}

/** A live session for this token hash ({ id, device, ... }) or null. Slides the idle expiry at most once a minute; a busy database only skips the slide. */
export function findSession(tokenHash, { now = Date.now(), db = authDb() } = {}) {
  const row = db.prepare('SELECT id, device, created_at, last_seen_at, idle_expires_at, expires_at FROM sessions WHERE token_hash = ? AND revoked_at IS NULL').get(tokenHash)
  if (!row) return null
  const at = iso(now)
  if (row.expires_at <= at || row.idle_expires_at <= at) return null
  if (!getAccount(db)) return null
  if (now - Date.parse(row.last_seen_at) >= TOUCH_EVERY_MS) {
    try {
      const idle = iso(Math.min(now + IDLE_MS, Date.parse(row.expires_at)))
      db.prepare('UPDATE sessions SET last_seen_at = ?, idle_expires_at = ? WHERE id = ?').run(at, idle, row.id)
    } catch (err) {
      if (!(err instanceof BusyError)) throw err
    }
  }
  return { id: row.id, device: row.device, createdAt: row.created_at }
}

/** Ends one session (by id) or a set. `except` keeps one id. Returns how many ended. */
export function revokeSession(id, reason, { now = Date.now(), db = authDb() } = {}) {
  return tx(db, 'write', () => {
    const at = iso(now)
    const n = revokeWhere(db, 'id = ?', [id], reason, at)
    if (n) addEvent(db, reason === 'logout' ? 'logout' : 'sessions_revoked', id, at)
    return n
  })
}
export function revokeOthers(keepId, { now = Date.now(), db = authDb() } = {}) {
  return tx(db, 'write', () => {
    const at = iso(now)
    const n = revokeWhere(db, 'id <> ?', [keepId ?? -1], 'revoked', at)
    if (n) addEvent(db, 'sessions_revoked', keepId, at)
    return n
  })
}
export function revokeAll({ now = Date.now(), db = authDb() } = {}) {
  return tx(db, 'write', () => {
    const at = iso(now)
    const n = revokeWhere(db, '1 = 1', [], 'all', at)
    addEvent(db, 'sessions_revoked', null, at)
    return n
  })
}

/** Live sessions, newest first, for the Security screen and the script. No token, no hash. */
export function listSessions({ now = Date.now(), db = authDb() } = {}) {
  const at = iso(now)
  return db.prepare('SELECT id, device, created_at, last_seen_at, idle_expires_at, expires_at FROM sessions WHERE revoked_at IS NULL AND expires_at > ? AND idle_expires_at > ? ORDER BY last_seen_at DESC, id DESC').all(at, at)
    .map((r) => ({ id: r.id, device: r.device, createdAt: r.created_at, lastSeenAt: r.last_seen_at, expiresAt: r.idle_expires_at < r.expires_at ? r.idle_expires_at : r.expires_at }))
}
export function recentEvents(limit = 20, { db = authDb() } = {}) {
  return db.prepare('SELECT at, kind, session_id FROM auth_events ORDER BY id DESC LIMIT ?').all(limit).map((r) => ({ at: r.at, kind: r.kind, sessionId: r.session_id }))
}

/** Removes sessions that can never be used again (expired, or revoked a day ago) and keeps the table small. Returns how many. */
export function sweepSessions({ now = Date.now(), db = authDb() } = {}) {
  return tx(db, 'write', () => db.prepare('DELETE FROM sessions WHERE expires_at <= ? OR idle_expires_at <= ? OR (revoked_at IS NOT NULL AND revoked_at <= ?)').run(iso(now), iso(now), iso(now - 24 * 60 * 60 * 1000)).changes)
}

export function counts({ db = authDb() } = {}) {
  return { account: Boolean(getAccount(db)), sessions: listSessions({ db }).length }
}
