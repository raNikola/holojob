// @vitest-environment jsdom
// What the browser asks of the server, and how many bytes come back, when the Jobs list is opened on a realistic list (17,000 active ads), opened again with nothing changed,
// filtered and sorted. The server's list is the route's own `listAnswer`; every call is counted with the size of its JSON answer (what goes over the wire, uncompressed).
// It prints a table (run with `--reporter=verbose` to read it) and pins only what a concrete inefficiency would break: a repeat open or a sort must not bring the 17,000 rows
// again, and a page is a page, not the list.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { scoredRow, routeRow as listRouteRow } from './setup/jobsListServer.js'
import { mountScreen, settle, stubServer, until, viewport } from './setup/jobsScreenHarness.js'

vi.setConfig({ testTimeout: 120000, hookTimeout: 120000 })

const N = 17000
const ROWS = Array.from({ length: N }, (_, i) => scoredRow(i, { jobId: `j${String(i).padStart(6, '0')}`, jobUrl: `https://x.example/${i}`, title: `${['Senior Product Manager', 'Product Owner', 'Delivery Lead'][i % 3]} ${i}`, jobopsScore: 30 + (i % 60) }))
const ROUTE = ROWS.map((r) => listRouteRow(r))

let screen
let log
beforeEach(() => {
  viewport(true)
  stubServer({ route: () => ({ status: 200, body: { ok: true, rows: ROUTE, meta: { filteredFile: 'ok', counts: {} } } }), scoredRows: ROWS, pageSize: 50 })
  const stub = globalThis.fetch
  log = []
  vi.stubGlobal('fetch', async (url, options = {}) => {
    const answer = await stub(url, options)
    const body = await answer.json().catch(() => null)
    const path = String(url).split('?')[0]
    const rows = Array.isArray(body?.rows) ? body.rows.length : null
    log.push({ call: `${options.method ?? 'GET'} ${path}`, sent: options.body ? String(options.body).length : 0, got: body ? JSON.stringify(body).length : 0, rows })
    return answer
  })
})
afterEach(async () => { await screen?.unmount(); screen = null; vi.restoreAllMocks(); vi.unstubAllGlobals() })

const total = () => ({ calls: log.length, sent: log.reduce((s, c) => s + c.sent, 0), got: log.reduce((s, c) => s + c.got, 0), rows: log.reduce((s, c) => s + (c.rows ?? 0), 0) })
const kb = (n) => `${(n / 1024).toFixed(0)} KB`
function report(step) {
  const t = total()
  const byCall = new Map()
  for (const c of log) { const e = byCall.get(c.call) ?? { n: 0, got: 0 }; e.n += 1; e.got += c.got; byCall.set(c.call, e) }
  console.log(`${step.padEnd(34)} requests ${String(t.calls).padStart(3)}  sent ${kb(t.sent).padStart(7)}  received ${kb(t.got).padStart(8)}  rows ${t.rows}\n${[...byCall].map(([k, e]) => `      ${e.n} x ${k} (${kb(e.got)})`).join('\n')}`)
  return t
}

describe('the Jobs list traffic on 17,000 active ads', () => {
  it('first open, repeat open, a filter, a sort', async () => {
    screen = await mountScreen({ stored: [] })
    await until(() => screen.rows().length > 0, { what: 'the first page' })
    await settle()
    const first = report('first open')
    expect(first.rows).toBeLessThan(2000) // a page and the cards, never the 17,000 rows

    await screen.unmount()
    log.length = 0
    screen = await mountScreen({ keepStorage: true })
    await until(() => screen.rows().length > 0, { what: 'the page again' })
    await settle()
    const again = report('open again, nothing changed')
    expect(again.rows).toBeLessThan(2000)

    log.length = 0
    const search = [...screen.container.querySelectorAll('input')].find((i) => /search/i.test(i.placeholder || i.getAttribute('aria-label') || ''))
    if (search) await screen.addTerm(search, 'Delivery')
    await settle()
    const filtered = report('filter: search "Delivery"')
    expect(filtered.rows).toBeLessThan(2000)
    expect(log.filter((c) => c.call.endsWith('/api/pipeline/health'))).toHaveLength(0) // a filter change does not poll the pipeline again (it restarted the poll before 2026-12-16)

    log.length = 0
    const title = [...screen.container.querySelectorAll('th button')].find((b) => /^Title/.test(b.textContent))
    if (title) await screen.click(title)
    await settle()
    const sorted = report('sort: Title')
    expect(sorted.rows).toBeLessThan(2000)
  })
})

// A note change: one ad's write, then what the other browser reads to catch up. The owner store is the real one on a temp folder, with 2,000 ads that hold owner data.
describe('the traffic of a note change', () => {
  it('one small write, one tiny revisions answer, and the other browser reads only the owner rows (the 17,000-row list is not asked again)', async () => {
    const fs = await import('node:fs')
    const path = await import('node:path')
    const { connect } = await import('../../scripts/db/connect.js')
    const { closeStoreDbs } = await import('../../scripts/db/storage.js')
    const { applyOwnerImport, loadOwnerData, patchOwnerData, previewOwnerImport } = await import('../../scripts/ad-owner-store.js')
    const { domainRevisions } = await import('../../scripts/job-list.js')
    const { tempDir } = await import('./db/helpers.js')
    const root = tempDir('traffic-')
    const data = path.join(root, 'data')
    connect(path.join(data, 'db', 'holojob.db')).close()
    fs.mkdirSync(path.join(data, 'config'), { recursive: true })
    fs.writeFileSync(path.join(data, 'config', 'storage.json'), JSON.stringify({ ad_owner_data: 'sqlite' }))
    const rows = Array.from({ length: 2000 }, (_, i) => ({ key: `url:https://x.example/${i}`, jobId: `j${i}`, notes: `a note of the owner, ad ${i}`, extraLinks: [], outreach: null }))
    const preview = previewOwnerImport(root, { rows })
    await applyOwnerImport(root, { rows, confirm: true, previewSha: preview.previewSha })
    const size = (value) => JSON.stringify(value).length
    const before = domainRevisions(root)
    const written = await patchOwnerData(root, { key: rows[0].key, jobId: rows[0].jobId, baseRev: loadOwnerData(root).rows[rows[0].key].rev, patch: { notes: 'changed' } })
    const after = domainRevisions(root)
    console.log(`note change: write answer ${size(written)} B; revisions answer ${size(after)} B; owner rows read by the other browser ${(size(loadOwnerData(root)) / 1024).toFixed(0)} KB (2,000 ads)`)
    expect(after.owner).not.toBe(before.owner)
    expect({ ...after, owner: null }).toEqual({ ...before, owner: null }) // list, state and applications did not move: the list is not asked again
    expect(size(written)).toBeLessThan(2000)
    closeStoreDbs()
  })
})
