// Passwords (docs/plans/auth.md 4.2, owner check 7): the format and cost, the pepper, the policy, no timing or equality shortcuts, and bounded memory under a flood.
import { describe, expect, it } from 'vitest'
import { MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH, QUEUE_LIMIT, SCRYPT_FLOOR, ScryptBusy, hashPassword, needsRehash, parseHash, passwordProblem, scryptLoad, verifyPassword } from '../../../scripts/auth/password.js'

const pepper = Buffer.alloc(32, 1)
const cheap = { N: 1024, r: 8, p: 1 } // a unit test of the format only; the callers never pass parameters

describe('the hash', () => {
  it('uses at least the OWASP minimum by default and carries its own parameters', async () => {
    expect(SCRYPT_FLOOR).toEqual({ N: 2 ** 17, r: 8, p: 1 })
    const stored = await hashPassword('a long enough password', pepper)
    expect(stored.startsWith('scrypt$131072$8$1$')).toBe(true)
    expect(parseHash(stored)).toMatchObject({ N: 131072, r: 8, p: 1 })
    expect(needsRehash(stored)).toBe(false)
  })

  it('round-trips, and a wrong password, a wrong pepper and the NFKC-equal spelling behave as they should', async () => {
    const stored = await hashPassword('pässword with ünicode', pepper, cheap)
    expect(await verifyPassword('pässword with ünicode', stored, pepper)).toBe(true)
    expect(await verifyPassword('pässword with ünicodf', stored, pepper)).toBe(false)
    expect(await verifyPassword('pässword with ünicode', stored, Buffer.alloc(32, 2))).toBe(false)
    expect(await verifyPassword('ｐässword with ünicode', stored, pepper)).toBe(true) // a full-width letter: NFKC makes it the same password
  })

  it('never verifies against an empty, malformed or oversized stored hash', async () => {
    for (const bad of [null, undefined, '', 'scrypt', 'scrypt$1024$8$1$$', 'bcrypt$10$a$b$c$d', 'scrypt$1000$8$1$AAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAA', 'scrypt$1073741824$8$1$AAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAA']) {
      expect(await verifyPassword('', bad, pepper)).toBe(false)
      expect(await verifyPassword('anything at all here', bad, pepper)).toBe(false)
    }
  })

  it('the same password hashes differently each time (a salt) and a weaker stored hash is marked for rehash', async () => {
    const a = await hashPassword('same password twice', pepper, cheap)
    const b = await hashPassword('same password twice', pepper, cheap)
    expect(a).not.toBe(b)
    expect(needsRehash(a)).toBe(true)
  })
})

describe('the policy', () => {
  it('asks for a length, not for character classes', () => {
    expect(passwordProblem('a'.repeat(MIN_PASSWORD_LENGTH - 1))).toMatch(/at least 12/)
    expect(passwordProblem('a'.repeat(MAX_PASSWORD_LENGTH + 1))).toMatch(/at most 128/)
    expect(passwordProblem('all lowercase words only')).toBeNull()
  })
  it('refuses the username, a listed password and one repeated character', () => {
    expect(passwordProblem('Holojob-Owner', 'holojob-owner')).toMatch(/username/)
    expect(passwordProblem('password12345')).toMatch(/common/)
    expect(passwordProblem('zzzzzzzzzzzzzz')).toMatch(/common/)
  })
  it('its messages never contain the password', () => {
    expect(passwordProblem('short-pw')).not.toContain('short-pw')
  })
})

describe('memory under a flood (owner check 7)', () => {
  it('runs one scrypt at a time, queues a few, and refuses the rest before any work', async () => {
    const stored = await hashPassword('flood target password', pepper, cheap)
    let peak = 0
    const watcher = setInterval(() => { peak = Math.max(peak, scryptLoad().running) }, 1)
    const results = await Promise.allSettled(Array.from({ length: 50 }, () => verifyPassword('flood target password', stored, pepper)))
    clearInterval(watcher)
    const refused = results.filter((r) => r.status === 'rejected' && r.reason instanceof ScryptBusy).length
    expect(peak).toBeLessThanOrEqual(1)
    expect(results.filter((r) => r.status === 'fulfilled').length).toBeLessThanOrEqual(1 + QUEUE_LIMIT)
    expect(refused).toBe(50 - results.filter((r) => r.status === 'fulfilled').length)
    expect(scryptLoad()).toEqual({ running: 0, waiting: 0 })
  })
})
