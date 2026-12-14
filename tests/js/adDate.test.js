// The Date column and the Job Details dates (owner brief 2026-12-14): the source's date is only shown as such when it is usable, a last-modified date says so, and the
// three dates (source, first seen by Holojob, apply by) never stand in for one another.
import { describe, expect, it } from 'vitest'
import { adDateOf, adDateSortValue, foundDateOf, parseAdDate, relativeAge, sourceDateOf } from '../../src/modules/jobs/adDate.js'

const today = new Date(2026, 11, 14).getTime() // local midnight
const daysAgo = (n) => new Date(2026, 11, 14 - n, 12).toISOString()

describe('the source date', () => {
  it('a usable datePosted is a posting date, shown relative with no suffix', () => {
    const date = adDateOf({ provider: 'stapply', datePosted: daysAgo(3), firstSeen: daysAgo(1) }, today)
    expect(date.kind).toBe('posted')
    expect(date.text).toBe('3d ago')
    expect(date.title).toMatch(/^Posted \d{4}-\d{2}-\d{2} by the source$/)
  })
  it('months and years once past thirty days', () => {
    expect(relativeAge(new Date(2026, 6, 14).getTime(), today)).toBe('5mo ago')
    expect(relativeAge(new Date(2024, 11, 14).getTime(), today)).toBe('2y ago')
  })
  it('Greenhouse gives the last change, and says so', () => {
    const date = adDateOf({ provider: 'greenhouse', datePosted: daysAgo(10), firstSeen: daysAgo(2) }, today)
    expect(date.kind).toBe('updated')
    expect(date.text).toBe('10d ago · Updated')
    expect(date.title).toContain('last change, not the posting date')
  })
  it('no usable date falls back to firstSeen, marked Found, and the source date stays absent', () => {
    for (const datePosted of ['', null, 'not a date', new Date(2027, 5, 1).toISOString()]) { // empty, unreadable, in the future
      const row = { provider: 'stapply', datePosted, firstSeen: daysAgo(2) }
      expect(adDateOf(row, today)).toMatchObject({ kind: 'found', text: '2d ago · Found' })
      expect(sourceDateOf(row, today)).toBeNull() // Job Details never shows Found as Posted
    }
    expect(adDateOf({ datePosted: '' }, today)).toBeNull()
  })
  it('epoch dates in seconds and milliseconds are read', () => {
    const ms = new Date(2026, 11, 11, 12).getTime()
    expect(parseAdDate(String(ms))).toBe(ms)
    expect(parseAdDate(String(Math.floor(ms / 1000)))).toBe(Math.floor(ms / 1000) * 1000)
  })
})

describe('the sort value', () => {
  it('is the displayed moment: the source date, else firstSeen; none sorts last', () => {
    const a = { datePosted: daysAgo(5), firstSeen: daysAgo(1) }
    const b = { datePosted: '', firstSeen: daysAgo(2) }
    expect(adDateSortValue(a, today)).toBe(Date.parse(a.datePosted))
    expect(adDateSortValue(b, today)).toBe(Date.parse(b.firstSeen))
    expect(adDateSortValue({}, today)).toBeNull()
    expect(foundDateOf(b, today).time).toBe(Date.parse(b.firstSeen))
  })
})
