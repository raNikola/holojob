// @vitest-environment jsdom
// Sources > Performance after the metrics cleanup (owner brief 2026-12-14): the table shows the defined columns with their definitions, a period control re-reads the
// figures (and only the figures: an unsaved switch edit stays), and a figure a source does not have is a dash.
import { createElement, act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import SourcePerformance from '../../src/components/sources/SourcePerformanceScreen.jsx'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const BOARDS = [{ name: 'jobspy', optIn: false, inStandardRun: true, active: true }, { name: 'ashby', optIn: false, inStandardRun: true, active: true }]
const row = (source, extra) => ({ source, fetched: 0, passedFilters: 0, seen: 0, ledgerAds: 0, newUnique: 0, duplicates: 0, fit: 0, inWindow: 0, boards: null, saved: 0, rejected: 0, applied: 0, ...extra })
let root
let container
afterEach(async () => {
  await act(async () => root?.unmount())
  container?.remove()
  vi.unstubAllGlobals()
})

async function mount() {
  const asked = []
  vi.stubGlobal('localStorage', { getItem: () => null, setItem() {}, removeItem() {} })
  vi.stubGlobal('fetch', vi.fn(async (url) => {
    if (String(url).startsWith('/api/source-analytics')) {
      asked.push(String(url))
      const days = new URL(url, 'http://x').searchParams.get('days')
      return new Response(JSON.stringify({ ok: true, minFitScore: 70, days: days ? Number(days) : null, runsRead: 3, windowKnown: true, limits: ['a limit'],
        sources: [row('jobspy', { fetched: days === '7' ? 11 : 99, ledgerAds: 50, inWindow: 7 }), row('ashby', { boards: 4, fetched: 20 })] }), { status: 200 })
    }
    return new Response(JSON.stringify({ boards: BOARDS }), { status: 200 })
  }))
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => { root.render(createElement(SourcePerformance)) })
  await act(async () => { await Promise.resolve() })
  await act(async () => { await Promise.resolve() })
  return asked
}

describe('Sources > Performance columns', () => {
  it('names every column with its definition and shows a dash where a source has no figure', async () => {
    await mount()
    const headers = [...container.querySelectorAll('thead th')].map((th) => th.textContent)
    for (const label of ['Total fetched', 'Distinct postings seen', 'Ledger ads (all time)', 'New unique ads', 'Duplicates', 'Fit 70 or more', 'In the Recommended window', 'Boards scanned', 'Saved', 'Rejected', 'Applied']) {
      expect(headers.some((h) => h.includes(label)), label).toBe(true)
    }
    expect(container.querySelectorAll('thead button[aria-label^="About "]').length).toBeGreaterThanOrEqual(12) // one definition per column
    const cells = (name) => [...[...container.querySelectorAll('tbody tr')].find((tr) => tr.textContent.includes(name)).querySelectorAll('td')].map((td) => td.textContent)
    expect(cells('LinkedIn')).toContain('—') // LinkedIn reads no boards: a dash, not a zero
    expect(cells('Ashby')).toContain('4')
  })

  it('the period re-reads the figures with the chosen days and leaves an unsaved switch alone', async () => {
    const asked = await mount()
    expect(asked[0]).toBe('/api/source-analytics?days=30') // the default period
    const sw = container.querySelector('button[role="switch"][aria-label="Search LinkedIn"]')
    await act(async () => { sw.click() })
    const select = container.querySelector('select')
    await act(async () => { select.value = '7'; select.dispatchEvent(new Event('change', { bubbles: true })) })
    await act(async () => { await Promise.resolve() })
    expect(asked.at(-1)).toBe('/api/source-analytics?days=7')
    expect(container.textContent).toContain('11') // the 7-day figure
    expect(container.querySelector('button[role="switch"][aria-label="Search LinkedIn"]').getAttribute('aria-checked')).toBe('false') // the edit survived
    await act(async () => { select.value = 'all'; select.dispatchEvent(new Event('change', { bubbles: true })) })
    await act(async () => { await Promise.resolve() })
    expect(asked.at(-1)).toBe('/api/source-analytics')
  })
})
