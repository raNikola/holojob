import http from 'node:http'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { handleWatchlistRequest, setWatchlistRunner } from '../../scripts/watchlist-handler.js'

let server
let base
let calls

beforeEach(async () => {
  calls = []
  server = http.createServer(async (req, res) => {
    if (!(await handleWatchlistRequest(req, res))) {
      res.statusCode = 404
      res.end('{}')
    }
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${server.address().port}`
})

afterEach(async () => {
  setWatchlistRunner()
  await new Promise((r) => server.close(r))
})

const cli = (reply) => setWatchlistRunner(async (command, input) => { calls.push({ command, input }); return reply })
const post = (path, body) => fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })

describe('/api/watchlist', () => {
  it('reads the list through the CLI', async () => {
    cli({ ok: true, companies: [{ key: 'acme', name: 'Acme' }] })
    const res = await fetch(`${base}/api/watchlist`)
    expect((await res.json()).companies[0].key).toBe('acme')
    expect(calls).toEqual([{ command: 'get', input: null }])
  })

  it('passes on only the field a command needs, so nothing else the browser sends reaches the store', async () => {
    cli({ ok: true, companies: [] })
    await post('/api/watchlist/add', { name: 'Acme', linkedin: { id: 1, status: 'verified' }, boards: [{ slug: 'evil' }] })
    await post('/api/watchlist/resolve', { key: 'acme', linkedin: { id: 9 } })
    await post('/api/watchlist/reprobe', { key: 'acme', boards: [{ slug: 'evil' }] })
    expect(calls).toEqual([{ command: 'add', input: { name: 'Acme' } }, { command: 'resolve', input: { key: 'acme' } }, { command: 'reprobe', input: { key: 'acme' } }])
  })

  it('routes the link paste and the starter packs, each with only its own field', async () => {
    cli({ ok: true, companies: [], segments: [] })
    await fetch(`${base}/api/watchlist/packs`)
    await post('/api/watchlist/add-links', { text: 'https://acme.recruitee.com', key: 'x', boards: [1] })
    await post('/api/watchlist/import-pack', { segments: ['remote-first'], text: 'x' })
    expect(calls).toEqual([
      { command: 'packs', input: null },
      { command: 'add-links', input: { text: 'https://acme.recruitee.com' } },
      { command: 'import-pack', input: { segments: ['remote-first'] } },
    ])
    expect((await fetch(`${base}/api/watchlist/packs`, { method: 'POST' })).status).toBe(405)
  })

  it('answers 400 for a refusal, 405 for a wrong method and ignores other paths', async () => {
    cli({ ok: false, errors: ['a company name is needed'] })
    expect((await post('/api/watchlist/add', {})).status).toBe(400)
    expect((await fetch(`${base}/api/watchlist`, { method: 'DELETE' })).status).toBe(405)
    expect((await fetch(`${base}/api/other`)).status).toBe(404)
  })
})
