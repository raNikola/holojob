/**
 * Passwords (docs/plans/auth.md 4.2): HMAC-SHA256(pepper, NFKC(password)) fed to scrypt (N=2^17, r=8, p=1, 128 MiB) with a random salt.
 * The hash string carries its own parameters: 'scrypt$N$r$p$<salt b64url>$<key b64url>'. The pepper comes from data/secrets/auth.json (secret-store.js), never from here.
 *
 * Memory: one scrypt runs at a time and at most QUEUE_LIMIT wait; past that `ScryptBusy` is thrown before any work (the route answers 503), so a flood of logins
 * cannot allocate 128 MiB each (owner check 7). Nothing in this file logs, and no message contains a password.
 */
import crypto from 'node:crypto'

export const SCRYPT_FLOOR = Object.freeze({ N: 2 ** 17, r: 8, p: 1 })
const KEY_LENGTH = 32
const SALT_LENGTH = 16
const MAXMEM = 256 * 1024 * 1024
export const MIN_PASSWORD_LENGTH = 12
export const MAX_PASSWORD_LENGTH = 128
export const QUEUE_LIMIT = 4

export class ScryptBusy extends Error {
  constructor() {
    super('too many sign-in attempts at once')
    this.name = 'ScryptBusy'
  }
}

export const normalizePassword = (password) => String(password ?? '').normalize('NFKC')

// The most common choices that pass a length check. A short list on purpose: the length floor does the real work (NIST 800-63B 5.1.1).
const COMMON = new Set([
  'password1234', 'password12345', 'passwordpassword', '123456789012', '1234567890123', 'qwertyuiop12', 'qwertyuiopas', 'qwerty123456', 'iloveyou1234', 'administrator',
  'letmein12345', 'welcome12345', 'abcdefghijkl', 'abc123abc123', '111111111111', '000000000000', 'changeme1234', 'holojob12345', 'holojobholojob', 'adminadmin12',
])

/** null when the password is acceptable, else a fixed message (never containing the password). */
export function passwordProblem(password, username = '') {
  const text = normalizePassword(password)
  if ([...text].length < MIN_PASSWORD_LENGTH) return `The password must have at least ${MIN_PASSWORD_LENGTH} characters.`
  if ([...text].length > MAX_PASSWORD_LENGTH) return `The password must have at most ${MAX_PASSWORD_LENGTH} characters.`
  const lower = text.toLowerCase()
  if (username && lower === normalizePassword(username).toLowerCase()) return 'The password must not be the username.'
  if (COMMON.has(lower) || /^(.)\1+$/.test(lower)) return 'That password is too common.'
  return null
}

// ---- one scrypt at a time -----------------------------------------------------------------------------------------------------------------------------------------
let running = false
const waiting = []
function acquire() {
  if (!running) {
    running = true
    return Promise.resolve()
  }
  if (waiting.length >= QUEUE_LIMIT) throw new ScryptBusy()
  return new Promise((resolve) => waiting.push(resolve))
}
function release() {
  const next = waiting.shift()
  if (next) next()
  else running = false
}
/** For tests: how many are running and waiting. */
export const scryptLoad = () => ({ running: running ? 1 : 0, waiting: waiting.length })

function derive(input, salt, { N, r, p }, length) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(input, salt, length, { N, r, p, maxmem: MAXMEM }, (err, key) => (err ? reject(err) : resolve(key)))
  })
}
const keyInput = (password, pepper) => crypto.createHmac('sha256', pepper).update(normalizePassword(password)).digest()

/** The stored form. `params` is for the unit test of the format only; the callers use the default (the floor). */
export async function hashPassword(password, pepper, params = SCRYPT_FLOOR) {
  await acquire()
  try {
    const salt = crypto.randomBytes(SALT_LENGTH)
    const key = await derive(keyInput(password, pepper), salt, params, KEY_LENGTH)
    return ['scrypt', params.N, params.r, params.p, salt.toString('base64url'), key.toString('base64url')].join('$')
  } finally {
    release()
  }
}

export function parseHash(stored) {
  const parts = String(stored ?? '').split('$')
  if (parts.length !== 6 || parts[0] !== 'scrypt') return null
  const [N, r, p] = [Number(parts[1]), Number(parts[2]), Number(parts[3])]
  if (![N, r, p].every((n) => Number.isInteger(n) && n > 0) || (N & (N - 1)) !== 0) return null
  if (128 * N * r > MAXMEM) return null
  const salt = Buffer.from(parts[4], 'base64url')
  const key = Buffer.from(parts[5], 'base64url')
  if (salt.length < 8 || key.length < 16) return null
  return { N, r, p, salt, key }
}

/** True / false; a malformed or empty stored hash is false (never equal to an empty key). */
export async function verifyPassword(password, stored, pepper) {
  const parsed = parseHash(stored)
  if (!parsed) return false
  await acquire()
  try {
    const actual = await derive(keyInput(password, pepper), parsed.salt, parsed, parsed.key.length)
    return actual.length === parsed.key.length && crypto.timingSafeEqual(actual, parsed.key)
  } finally {
    release()
  }
}

/** True when a stored hash is weaker than the current floor (rehash it on the next successful login). */
export function needsRehash(stored) {
  const parsed = parseHash(stored)
  return !parsed || parsed.N < SCRYPT_FLOOR.N || parsed.r < SCRYPT_FLOOR.r || parsed.p < SCRYPT_FLOOR.p
}

let dummy = null
/** Costs what a real verify costs, for a username that does not exist (no timing difference between "no such user" and "wrong password"). Always false. */
export async function verifyDummy(password) {
  dummy ??= await hashPassword('dummy password for timing only', Buffer.alloc(32, 7))
  await verifyPassword(password, dummy, Buffer.alloc(32, 7))
  return false
}
