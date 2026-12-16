/**
 * Login throttling (docs/plans/auth.md 4.4, owner check 3). Two counters: per real client address (5 failures) and one global (20 failures, a spread-out guess).
 * After the limit within WINDOW_MS the next attempts are refused with a Retry-After that starts at 30 s and doubles per further failure up to 15 minutes; a success clears the
 * address (and the global counter). Held in memory: a restart clears it, which costs an attacker nothing and the owner script `unlock` does the same. The map is bounded.
 * A session that already exists is never touched by this: only new logins wait.
 */
export const WINDOW_MS = 15 * 60 * 1000
const BASE_LOCK_MS = 30 * 1000
const MAX_LOCK_MS = 15 * 60 * 1000
const LIMITS = { ip: 5, global: 20 }
const MAX_KEYS = 10000

const lockFor = (over) => Math.min(BASE_LOCK_MS * 2 ** Math.max(0, over), MAX_LOCK_MS)

export function createThrottle({ now = () => Date.now() } = {}) {
  const entries = new Map() // key -> { fails, first, lockedUntil }
  const GLOBAL = '*'

  function live(key) {
    const entry = entries.get(key)
    if (!entry) return null
    if (now() - entry.first > WINDOW_MS && now() >= entry.lockedUntil) {
      entries.delete(key)
      return null
    }
    return entry
  }
  function record(key, limit) {
    let entry = live(key)
    if (!entry) {
      if (entries.size >= MAX_KEYS) entries.delete(entries.keys().next().value)
      entry = { fails: 0, first: now(), lockedUntil: 0 }
      entries.set(key, entry)
    }
    entry.fails += 1
    if (entry.fails >= limit) entry.lockedUntil = now() + lockFor(entry.fails - limit)
  }
  return {
    /** { ok: true } or { ok: false, retryAfter } (seconds). Cheap: runs before any hashing. */
    check(ip) {
      const wait = Math.max(live(ip)?.lockedUntil ?? 0, live(GLOBAL)?.lockedUntil ?? 0) - now()
      return wait > 0 ? { ok: false, retryAfter: Math.ceil(wait / 1000) } : { ok: true }
    },
    fail(ip) {
      record(ip, LIMITS.ip)
      record(GLOBAL, LIMITS.global)
    },
    success(ip) {
      entries.delete(ip)
      entries.delete(GLOBAL)
    },
    /** The owner script's `unlock` runs in another process; this is for the server's own use and for tests. */
    reset() {
      entries.clear()
    },
    size: () => entries.size,
  }
}

export const loginThrottle = createThrottle()
