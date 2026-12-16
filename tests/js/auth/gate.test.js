// Authorization (docs/plans/auth.md 4.6, section 8): nothing behind the gate runs without a live session; path tricks do not get past it; the account store failing closes it.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { handleApiRoutes } from '../../../scripts/api-handler.js'
import { API_ROUTES, SETTINGS_HANDLERS } from '../../../scripts/api/table.js'
import { PUBLIC_ROUTES } from '../../../scripts/auth/access.js'
import { COOKIE_NAME } from '../../../scripts/auth/service.js'
import { ABSOLUTE_MS, IDLE_MS, hashToken, insertSession, newToken, revokeSession, revokeAll } from '../../../scripts/auth/store.js'
import { closeStoreDbs } from '../../../scripts/db/storage.js'
import { call, setupData } from './harness.js'

import fs from 'node:fs'
import path from 'node:path'
import { BODY_TYPES } from '../../../scripts/request-guard.js'

// What a browser sends on a same-site write: its own Origin and Sec-Fetch-Site.
const api = (method, url, opts = {}) => {
  const host = opts.host ?? 'localhost'
  const type = BODY_TYPES[`${method} ${url}`]
  return call(handleApiRoutes, method, url, { ...opts, host, headers: { origin: `http://${host}`, 'sec-fetch-site': 'same-origin', ...(type ? { 'content-type': type } : {}), ...opts.headers }, raw: type ? 'x' : undefined })
}

// Every handler is replaced for these tests by a recorder that answers 204-ish; the gate runs in front of the real table.
const real = []
SETTINGS_HANDLERS.forEach((e) => { e.kind = 'settings' }) // (marks the stub rule below; removed with the file)
let reached = []
beforeEach(async () => {
  await setupData()
  reached = []
  for (const entry of [...API_ROUTES, ...SETTINGS_HANDLERS].filter((e) => e.access === 'private')) { // the public ones stay real
    real.push([entry, entry.handle])
    const catchAll = entry.kind === 'settings' || (entry.path === undefined && entry.prefix === undefined && !entry.regex)
    entry.handle = (req, res) => {
      if (catchAll && PUBLIC_ROUTES.includes(`${req.method} ${req.url.split('?')[0]}`)) return false // a real catch-all handler declines what is not its own
      reached.push(entry.id); if (!res.writableEnded) { res.statusCode = 200; res.end('{}') } return true }
  }
})
afterEach(() => {
  for (const [entry, handle] of real.splice(0)) entry.handle = handle
  closeStoreDbs()
})

const newSession = (now) => { const token = newToken(); insertSession({ tokenHash: hashToken(token), device: 'Test', now }); return `${COOKIE_NAME}=${token}` }

// One sample request per kind of entry. The two pattern routes need an example that matches them.
const SAMPLES = ['/api/cvs/abc/file', '/api/runs/abc']
function privateRequests() {
  const out = []
  for (const route of API_ROUTES.filter((r) => r.access === 'private')) {
    const methods = route.methods ?? ['GET', 'POST']
    const urls = route.path !== undefined ? [].concat(route.path) : route.prefix !== undefined ? [`${route.prefix}x`] : route.regex ? SAMPLES.filter((u) => route.regex.test(u)) : ['/api/anything/at/all']
    for (const url of urls) for (const method of methods) out.push([method, url])
  }
  return out
}

describe('default deny', () => {
  it('covers every private route in the table (the samples are not empty)', () => {
    expect(privateRequests().length).toBeGreaterThan(80)
  })

  it('every private route answers 401 without a session and no handler is called', async () => {
    for (const [method, url] of privateRequests()) {
      const r = await api(method, url, { body: method === 'GET' ? undefined : {} })
      expect([method, url, r.status]).toEqual([method, url, 401])
      expect(r.data).toEqual({ error: 'auth_required' })
    }
    expect(reached).toEqual([])
  })

  it('and reaches its handler with a live session', async () => {
    const cookie = newSession()
    for (const [method, url] of privateRequests()) {
      const r = await api(method, url, { body: method === 'GET' ? undefined : {}, cookie })
      expect([method, url, r.status]).toEqual([method, url, 200])
    }
    expect(reached.length).toBeGreaterThan(80)
  })

  it('the settings and budget handlers are behind it too', async () => {
    for (const url of ['/api/ai/settings', '/api/secrets', '/api/sources', '/api/schedules', '/api/watchlist', '/api/mutes', '/api/update-check']) {
      expect((await api('GET', url)).status).toBe(401)
    }
    expect(reached).toEqual([])
  })

  it('every public route is reachable without a session and answers on its own', async () => {
    expect((await api('GET', '/api/health')).data).toEqual({ ok: true })
    expect((await api('GET', '/api/auth/status')).status).toBe(200)
    expect(PUBLIC_ROUTES).toHaveLength(4)
  })

  it('path and method tricks never reach a private handler without a session', async () => {
    const tricks = [
      ['GET', '/api//config'], ['GET', '/API/config'], ['GET', '/api/./config'], ['GET', '/api/config/'], ['GET', '/api/%63onfig'], ['GET', '/api/config%00'], ['GET', '/api/auth/../config'],
      ['GET', '/api/auth/status/'], ['GET', '/api/auth/status%2f'], ['GET', '/api/Auth/status'], ['POST', '/api/auth/login/'], ['POST', '/api/auth/login%2f'], ['PUT', '/api/auth/login'],
      ['GET', '/api/auth/login'], ['GET', '/api/auth/logout'], ['DELETE', '/api/auth/status'], ['POST', '/api/health'], ['HEAD', '/api/health'], ['OPTIONS', '/api/config'], ['HEAD', '/api/config'],
      ['GET', '/api/auth/status/../session'], ['GET', '/api/pipeline/health'], ['GET', '/api/auth/session'],
    ]
    for (const [method, url] of tricks) {
      const r = await api(method, url, { body: ['POST', 'PUT', 'DELETE'].includes(method) ? {} : undefined })
      expect([method, url, [401, 404, 405].includes(r.status) && r.status !== 200]).toEqual([method, url, true])
    }
    expect(reached.filter((id) => !id.startsWith('auth.') && id !== 'system.health')).toEqual([])
  })

  it('the query string does not change the decision', async () => {
    expect((await api('GET', '/api/config?x=/api/health')).status).toBe(401)
    expect((await api('GET', '/api/health?x=1')).status).toBe(200)
  })
})

describe('what counts as a session', () => {
  const cases = {
    'no cookie': () => undefined,
    'a garbage cookie': () => `${COOKIE_NAME}=garbage`,
    'a well-formed token that was never issued': () => `${COOKIE_NAME}=${newToken()}`,
    'the cookie under another name': () => `holojob_session=${newToken()}`,
    'an idle-expired session': () => newSession(Date.now() - IDLE_MS - 60_000),
    'an absolutely expired session': () => newSession(Date.now() - ABSOLUTE_MS - 60_000),
  }
  for (const [name, make] of Object.entries(cases)) {
    it(`${name} is not one`, async () => {
      expect((await api('GET', '/api/config', { cookie: make() })).status).toBe(401)
    })
  }

  it('a revoked session stops working at once, and ending all sessions ends them all', async () => {
    const token = newToken()
    const { id } = insertSession({ tokenHash: hashToken(token), device: 'Test' })
    const cookie = `${COOKIE_NAME}=${token}`
    expect((await api('GET', '/api/config', { cookie })).status).toBe(200)
    revokeSession(id, 'revoked')
    expect((await api('GET', '/api/config', { cookie })).status).toBe(401)
    const other = newSession()
    expect((await api('GET', '/api/config', { cookie: other })).status).toBe(200)
    revokeAll()
    expect((await api('GET', '/api/config', { cookie: other })).status).toBe(401)
  })

  it('a valid cookie that arrives over plain HTTP from a non-local host is refused (a leaked cookie is useless)', async () => {
    const cookie = newSession()
    const r = await api('GET', '/api/config', { cookie, host: 'holojob.example', peer: '192.168.1.50' })
    expect(r.status).toBe(401)
  })

  it('the same cookie works through the trusted proxy over HTTPS', async () => {
    const cookie = newSession()
    const r = await api('GET', '/api/config', { cookie, host: 'holojob.example', peer: '127.0.0.1', https: true })
    expect(r.status).toBe(200)
  })

  it('a LAN device that sends X-Forwarded-Proto itself gets nothing from it', async () => {
    const cookie = newSession()
    const r = await api('GET', '/api/config', { cookie, host: 'holojob.example', peer: '192.168.1.50', https: true })
    expect(r.status).toBe(401)
  })
})

describe('locked states', () => {
  it('with no account every private route is locked: setup_required, never open', async () => {
    closeStoreDbs()
    process.env.HOLOJOB_DATA_DIR = fs.mkdtempSync(path.join(process.env.HOLOJOB_DATA_DIR, 'empty-')) // a data folder of its own, no account in it
    await setupData({ account: false })
    const r = await api('GET', '/api/config')
    expect(r).toMatchObject({ status: 401, data: { error: 'setup_required' } })
    expect((await api('GET', '/api/auth/status')).data).toEqual({ setup: true, authenticated: false })
    expect(reached).toEqual([])
  })

  it('a missing or outdated account store fails closed with 503, public routes still answer', async () => {
    closeStoreDbs()
    process.env.HOLOJOB_DATA_DIR = `${process.env.HOLOJOB_DATA_DIR}/nowhere`
    expect((await api('GET', '/api/config')).status).toBe(503)
    expect((await api('GET', '/api/health')).status).toBe(200)
    expect((await api('GET', '/api/auth/status')).data).toMatchObject({ authenticated: false })
    expect(reached).toEqual([])
  })

  it('every /api answer is no-store', async () => {
    expect((await api('GET', '/api/config')).headers['cache-control']).toBe('no-store')
    expect((await api('GET', '/api/health')).headers['cache-control']).toBe('no-store')
  })
})
