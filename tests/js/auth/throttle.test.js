// Login throttling (docs/plans/auth.md 4.4): per real client address and global, backoff, success clears, bounded memory.
import { describe, expect, it } from 'vitest'
import { WINDOW_MS, createThrottle } from '../../../scripts/auth/throttle.js'

const clock = () => { const c = { t: 1_000_000, now: () => c.t, advance: (ms) => { c.t += ms } }; return c }

describe('the throttle', () => {
  it('lets the first four failures through, refuses the fifth attempt with a growing Retry-After', () => {
    const c = clock()
    const t = createThrottle({ now: c.now })
    for (let i = 0; i < 4; i += 1) { expect(t.check('1.1.1.1').ok).toBe(true); t.fail('1.1.1.1') }
    t.fail('1.1.1.1') // the fifth
    const first = t.check('1.1.1.1')
    expect(first).toEqual({ ok: false, retryAfter: 30 })
    c.advance(31_000)
    expect(t.check('1.1.1.1').ok).toBe(true)
    t.fail('1.1.1.1')
    expect(t.check('1.1.1.1').retryAfter).toBe(60)
  })

  it('caps the wait at 15 minutes', () => {
    const c = clock()
    const t = createThrottle({ now: c.now })
    for (let i = 0; i < 40; i += 1) { t.fail('2.2.2.2'); c.advance(1000) }
    expect(t.check('2.2.2.2').retryAfter).toBeLessThanOrEqual(900)
  })

  it('one client address does not lock another (the real address is the key)', () => {
    const t = createThrottle()
    for (let i = 0; i < 5; i += 1) t.fail('3.3.3.3')
    expect(t.check('3.3.3.3').ok).toBe(false)
    expect(t.check('4.4.4.4').ok).toBe(true)
  })

  it('a spread-out guess trips the global counter for everyone', () => {
    const t = createThrottle()
    for (let i = 0; i < 20; i += 1) t.fail(`10.0.0.${i}`) // 20 addresses, one failure each
    expect(t.check('10.9.9.9').ok).toBe(false)
  })

  it('a success clears the address, and old failures expire', () => {
    const c = clock()
    const t = createThrottle({ now: c.now })
    for (let i = 0; i < 4; i += 1) t.fail('5.5.5.5')
    t.success('5.5.5.5')
    t.fail('5.5.5.5')
    expect(t.check('5.5.5.5').ok).toBe(true)
    for (let i = 0; i < 3; i += 1) t.fail('6.6.6.6')
    c.advance(WINDOW_MS + 1000)
    t.fail('6.6.6.6'); t.fail('6.6.6.6')
    expect(t.check('6.6.6.6').ok).toBe(true) // three old ones expired, two new ones
  })

  it('keeps a bounded number of addresses', () => {
    const t = createThrottle()
    for (let i = 0; i < 12000; i += 1) t.fail(`a${i}`)
    expect(t.size()).toBeLessThanOrEqual(10001)
  })
})
