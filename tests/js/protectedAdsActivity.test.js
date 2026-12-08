/** The Activity screen gets every Applied, Saved or Keep ad a Re-scrape left out, with a fixed reason, and no contact data in a title (owner, 2026-12-08). */
import { describe, expect, it } from 'vitest'
import { message, project } from '../../scripts/run-history.js'

const record = (protectedAds) => ({ runId: 'abc', status: 'ok', startedAt: '2026-12-08T10:00:00Z', issues: [], protectedAds })

describe('protected ads in a run record', () => {
  it('keeps each ad with its codes and withholds a title that carries an address', () => {
    const shown = project(record({ checked: 3, more: 0, left: [
      { jobId: 'manual-1', title: 'Product Manager', company: 'Acme', items: [{ step: 'reading', reason: 'privacy' }] },
      { jobId: 'b', title: 'Write to someone@example.com', company: 'Acme', items: [{ step: 'reading', reason: 'free text from somewhere' }] },
    ] })).protectedAds
    expect(shown.left.map((one) => one.items[0].reason)).toEqual(['privacy', 'not_reached'])
    expect(JSON.stringify(shown)).not.toContain('example.com')
  })

  it('does not hide a stop in the Applied, Saved and Keep group', () => {
    const line = 'Stopped: run spend limit, 2 ads waiting (reading, Applied, Saved and Keep ads)'
    expect(message(line)).toBe(line)
  })
})
