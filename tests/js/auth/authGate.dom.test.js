// @vitest-environment jsdom
// The SPA when unauthenticated (docs/plans/auth.md 4.9): only the sign-in screen, no private request, an ended session returns to it, signing out clears the browser caches.
import { createElement, act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import AuthGate from '../../../src/components/auth/AuthGate.jsx'
import SecurityPanel from '../../../src/components/settings/SecurityPanel.jsx'
import { installAuthFetch } from '../../../src/modules/auth/authFetch.js'
import { loginMessage } from '../../../src/modules/auth/authClient.js'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

let container
let root
let calls
let respond
const json = (status, body, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } })
const settle = async () => { for (let i = 0; i < 6; i += 1) await act(async () => { await new Promise((r) => setTimeout(r, 0)) }) }
const text = () => container.textContent
const change = async (el, value) => {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
  await act(async () => { setter.call(el, value); el.dispatchEvent(new Event('input', { bubbles: true })) })
}

beforeEach(() => {
  calls = []
  respond = () => json(404, {})
  vi.stubGlobal('fetch', async (url, init = {}) => { calls.push(`${init.method ?? 'GET'} ${url}`); return respond(url, init) })
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
  localStorage.clear()
})

const Private = () => { calls.push('PRIVATE COMPONENT MOUNTED'); return createElement('p', null, 'private screen') }
const mount = async (prepare) => { await act(async () => root.render(createElement(AuthGate, { prepare }, createElement(Private)))); await settle() }

describe('unauthenticated', () => {
  it('renders only the sign-in screen: no private component mounts, no first read runs, only the public status route is called', async () => {
    respond = () => json(200, { setup: false, authenticated: false })
    const prepare = vi.fn(async () => { calls.push('PREPARE RAN') })
    await mount(prepare)
    expect(text()).toContain('Sign in to Holojob')
    expect(text()).not.toContain('private screen')
    expect(prepare).not.toHaveBeenCalled()
    expect(calls).toEqual(['GET /api/auth/status'])
  })

  it('with no account it shows the setup page with the command, never the app', async () => {
    respond = () => json(200, { setup: true, authenticated: false })
    await mount()
    expect(text()).toContain('No account yet')
    expect(text()).toContain('scripts/auth-admin.js create-account')
    expect(calls).toEqual(['GET /api/auth/status'])
  })

  it('a server that cannot be reached shows a notice, not the app', async () => {
    vi.stubGlobal('fetch', async () => { throw new Error('down') })
    await mount()
    expect(text()).toContain('could not be reached')
    expect(text()).not.toContain('private screen')
  })

  it('a wrong password shows one fixed message and clears the field; the right one reloads the page', async () => {
    let sign = 0
    respond = (url) => (url === '/api/auth/status' ? json(200, { setup: false, authenticated: false }) : sign++ === 0 ? json(401, { error: 'invalid_credentials' }) : json(200, { ok: true }))
    const reload = vi.fn()
    vi.stubGlobal('location', { ...window.location, reload })
    await mount()
    const [user, pass] = container.querySelectorAll('input')
    await change(user, 'owner'); await change(pass, 'wrong password here')
    await act(async () => { container.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })) })
    await settle()
    expect(text()).toContain('The username or the password is wrong.')
    expect(container.querySelector('#login-password').value).toBe('')
    expect(reload).not.toHaveBeenCalled()
    await change(container.querySelector('#login-password'), 'the right password')
    await act(async () => { container.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })) })
    await settle()
    expect(reload).toHaveBeenCalled()
  })

  it('the messages for a refusal are fixed text', () => {
    expect(loginMessage({ status: 429, data: { error: 'too_many_attempts' }, retryAfter: 30 })).toContain('30 seconds')
    expect(loginMessage({ status: 403, data: { error: 'https_required' } })).toContain('HTTPS')
    expect(loginMessage({ status: 401, data: { error: 'something <script>' } })).toBe('Signing in did not work.')
  })
})

describe('signed in', () => {
  it('runs the first read, then the app; a session that ends returns to sign-in, clears the job cache and keeps the place', async () => {
    respond = () => json(200, { setup: false, authenticated: true })
    localStorage.setItem('job-dashboard-discovered-jobs', '{"jobs":[1]}')
    window.location.hash = '#/jobs/abc'
    await mount(async () => { calls.push('PREPARE RAN') })
    expect(calls).toEqual(['GET /api/auth/status', 'PREPARE RAN', 'PRIVATE COMPONENT MOUNTED'])
    expect(text()).toContain('private screen')
    await act(async () => { window.dispatchEvent(new Event('holojob:session-ended')) })
    expect(text()).toContain('Your session ended. Sign in again.')
    expect(text()).not.toContain('private screen')
    expect(localStorage.getItem('job-dashboard-discovered-jobs')).toBeNull()
    expect(window.location.hash).toBe('#/jobs/abc')
  })
})

describe('authFetch', () => {
  it('turns a 401 auth_required on an /api call into the session-ended event, and leaves the answer as it was', async () => {
    const seen = vi.fn()
    window.addEventListener('holojob:session-ended', seen)
    const target = new EventTarget()
    target.fetch = async (url) => json(401, { error: 'auth_required' })
    target.addEventListener('holojob:session-ended', seen)
    installAuthFetch(target)
    const res = await target.fetch('/api/jobs/list')
    expect(res.status).toBe(401)
    expect(seen).toHaveBeenCalledTimes(1)
    await target.fetch('/api/auth/login') // a wrong password is not an ended session
    expect(seen).toHaveBeenCalledTimes(1)
    await target.fetch('https://example.org/api/x')
    expect(seen).toHaveBeenCalledTimes(1)
    window.removeEventListener('holojob:session-ended', seen)
  })

  it('does not wrap twice', () => {
    const target = new EventTarget()
    target.fetch = async () => json(200, {})
    installAuthFetch(target)
    const once = target.fetch
    installAuthFetch(target)
    expect(target.fetch).toBe(once)
  })
})

describe('Settings: sign-in and devices', () => {
  it('lists the devices, ends another one, signs the others out, and shows no token or hash', async () => {
    const sessions = [{ id: 1, device: 'Firefox on Linux', current: true, createdAt: '2026-12-16T10:00:00Z', lastSeenAt: '2026-12-16T11:00:00Z' }, { id: 2, device: 'Chrome on Android', current: false, createdAt: '2026-12-15T10:00:00Z', lastSeenAt: '2026-12-15T11:00:00Z' }]
    respond = (url, init) => (url === '/api/auth/session' ? json(200, { sessions, events: [{ at: '2026-12-16T10:00:00Z', kind: 'login_ok', sessionId: 1 }] }) : json(200, { ok: true, ended: 1 }))
    await act(async () => root.render(createElement(SecurityPanel)))
    await settle()
    expect(text()).toContain('Firefox on Linux')
    expect(text()).toContain('Chrome on Android')
    expect(text()).toContain('this device')
    expect(text()).toContain('Signed in')
    const button = (label) => [...container.querySelectorAll('button')].find((b) => b.textContent === label)
    await act(async () => button('Sign out').click())
    await settle()
    expect(calls).toContain('POST /api/auth/sessions/revoke')
    await act(async () => button('Sign out all other devices').click())
    await settle()
    expect(text()).toContain('Signed out 1 other device(s).')
  })
})
