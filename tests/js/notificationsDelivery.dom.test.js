// @vitest-environment jsdom
// Settings > Notifications must render whatever the server has stored (owner bug 2026-12-19: "Send test" arrived, then the whole page went blank and stayed blank).
// The real routes, engine and Telegram sender write the state in a temp folder (fake fetch, nothing is sent), and the real panel renders what they wrote.
import { createElement, act } from 'react'
import { createRoot } from 'react-dom/client'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import NotificationsPanel, { NotificationForm, blankNotification } from '../../src/components/settings/NotificationsPanel.jsx'
import { handleNotificationsRequest } from '../../scripts/notifications-handler.js'
import { createNotifyEngine } from '../../scripts/notify-engine.js'
import { readState, saveConfig } from '../../scripts/notify-store.js'
import { sendTelegram } from '../../scripts/notify-telegram.js'
import { setSecretsRoot, setTelegramSecret } from '../../scripts/secret-store.js'
import { emptyStore } from '../../scripts/application-store.js'
import { DEFAULT_FIXED } from '../../src/modules/notifications/model.js'
import { clearListIndex, handleJobsListRequest, listMatches } from '../../scripts/job-list.js'
import { cutOver, writeApplications } from './db/cutOver.js'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const NOW = Date.parse('2026-11-20T12:00:00Z')
const ENV = ['HOLOJOB_NOTIFICATIONS_FILE', 'HOLOJOB_NOTIFICATION_STATE_FILE']
let root
let previous
let mounted
let errors
let telegram // what the fake Telegram does next
let matches // what the fake Jobs list answers

const answers = {
  ok: async () => ({ ok: true, status: 200, json: async () => ({ ok: true, result: { message_id: 1 } }) }),
  refused: async () => ({ ok: false, status: 400 }),
  offline: async () => { throw new Error('offline') },
  slow: (_url, { signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')))),
}

const note = (over = {}) => ({
  name: 'Remote PM', enabled: true, onlyNew: true, channels: ['telegram'], when: { type: 'run' },
  content: { newMatches: true, totalMatches: true, waiting: true }, query: { mode: 'active', filters: { fitView: 'all' }, recent: false }, ...over,
})

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'holojob-notify-ui-'))
  previous = ENV.map((name) => process.env[name])
  process.env.HOLOJOB_NOTIFICATIONS_FILE = path.join(root, 'data/config/notifications.json')
  process.env.HOLOJOB_NOTIFICATION_STATE_FILE = path.join(root, 'data/analytics/notification-state.json')
  setSecretsRoot(path.join(root, 'secrets'))
  setTelegramSecret({ botToken: '123456789:AAbbCCddEEffGGhhIIjjKKllMMnnOOpp', chatId: '42' })
  telegram = answers.ok
  matches = async () => ({ ids: ['a', 'b'], total: 2, waiting: 1 })
  errors = []
})

afterEach(async () => {
  await unmount()
  vi.unstubAllGlobals()
  setSecretsRoot()
  ENV.forEach((name, i) => { if (previous[i] === undefined) delete process.env[name]; else process.env[name] = previous[i] })
  fs.rmSync(root, { recursive: true, force: true })
})

const engine = () => createNotifyEngine({
  root, now: () => NOW, matches: (query) => matches(query),
  send: { telegram: (text) => sendTelegram(text, { fetchImpl: (...args) => telegram(...args), timeoutMs: 20 }) },
})

/** One request to the real route handler. */
const route = (method, url, body) => new Promise((resolve) => {
  const req = new EventEmitter()
  Object.assign(req, { method, url, headers: {}, setEncoding() {}, resume() {} })
  const res = { statusCode: 200, setHeader() {}, end(text) { resolve({ status: this.statusCode, body: JSON.parse(text) }) } }
  handleNotificationsRequest(req, res, { service: { engine: engine(), reload() {} }, matches: (query) => matches(query) })
  setImmediate(() => { if (body) req.emit('data', Buffer.from(body)); req.emit('end') })
})

const serve = (handler = route) => vi.stubGlobal('fetch', async (url, init = {}) => {
  if (url === '/api/jobs/list') return { ok: true, json: async () => ({ counts: { facets: { sites: [], providers: [], companyOptions: [], statusOptions: [] } } }) }
  const { status, body } = await handler(init.method ?? 'GET', url, init.body)
  return { ok: status < 400, json: async () => body }
})

async function until(check) {
  for (let i = 0; i < 200; i += 1) {
    if (check()) return
    await act(() => new Promise((resolve) => setTimeout(resolve, 10)))
  }
  throw new Error(`not reached: ${errors.map((e) => e.stack).join('\n') || document.body.textContent}`)
}

async function mount(element) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const app = createRoot(container, { onUncaughtError: (e) => errors.push(e) })
  mounted = { app, container }
  await act(async () => { app.render(element) })
  return container
}

async function unmount() {
  await act(async () => mounted?.app.unmount())
  mounted?.container.remove()
  mounted = null
}

/** Open the panel as a page load does, and wait for it to show what the server holds. */
async function openPanel() {
  await unmount()
  const container = await mount(createElement(NotificationsPanel))
  await until(() => errors.length || container.textContent.includes('last deliveries'))
  expect(errors).toEqual([])
  return container
}

const click = (container, label) => act(async () => [...container.querySelectorAll('button')].find((b) => b.textContent === label).click())

describe('Send test', () => {
  it('shows the delivery, and still does after a page load', async () => {
    serve()
    let container = await openPanel()
    await click(container, 'Send test')
    await until(() => errors.length || container.textContent.includes('Test · Sent'))
    expect(errors).toEqual([])
    container = await openPanel()
    expect(container.textContent).toContain('Test · Sent')
  })

  it.each([['refused', 'Telegram refused the chat'], ['offline', 'could not be reached'], ['slow', 'did not answer in time']])('shows a failure (%s)', async (kind, words) => {
    telegram = answers[kind]
    serve()
    let container = await openPanel()
    await click(container, 'Send test')
    await until(() => errors.length || container.textContent.includes(words))
    expect(errors).toEqual([])
    container = await openPanel()
    expect(container.textContent).toContain('Test · Failed')
  })

  it('shows the line a test without secrets leaves behind', async () => {
    setSecretsRoot(path.join(root, 'no-secrets'))
    expect((await route('POST', '/api/notifications/test', JSON.stringify({ channel: 'telegram' }))).body.ok).toBe(false)
    serve()
    const container = await openPanel()
    expect(container.textContent).toContain('is not connected')
    expect(container.textContent).toContain('Telegram is not set up yet')
  })
})

describe('the other deliveries, each the first ever', () => {
  const finished = { runId: 'r1', status: 'ok', startedAt: new Date(NOW).toISOString(), finishedAt: new Date(NOW + 1000).toISOString() }
  const afterRun = async () => {
    const e = engine()
    await e.lookAtRuns([]) // the first look: only what finishes from now on
    await e.lookAtRuns([finished])
  }
  const timed = { type: 'schedule', startDate: '2026-11-20', time: '12:15', zone: 'UTC', repeat: { type: 'repeat', every: 1, unit: 'day' }, ends: { type: 'never' } }
  const save = (notifications, fixed = DEFAULT_FIXED) => expect(saveConfig({ notifications, fixed }).ok).toBe(true)

  const cases = {
    'a finished run': [async () => { save([note()]); await afterRun() }, 'Remote PM · Sent'],
    'nothing new': [async () => { matches = async () => ({ ids: [], total: 0, waiting: 0 }); save([note()]); await afterRun() }, 'Remote PM · Not sent: nothing new'],
    'the list unreadable': [async () => { matches = async () => null; save([note()]); await afterRun() }, 'The Jobs list could not be read'],
    'a timed one': [async () => { save([note({ when: timed })]); await engine().timed(JSON.parse(fs.readFileSync(process.env.HOLOJOB_NOTIFICATIONS_FILE)).notifications[0].id) }, 'Remote PM · Sent'],
    'a run event': [async () => { save([], { ...DEFAULT_FIXED, runEvents: { enabled: true } }); await afterRun() }, 'Run event · Sent'],
    'follow-ups due': [async () => {
      const id = 'app-0000000000000001'
      writeApplications(root, { ...emptyStore(), applications: { [id]: { id, posting: { jobId: null, company: 'Acme', title: 'PM' }, attempt: { appliedDate: '2026-10-01' }, events: [{ id: `${id}:1`, seq: 1, type: 'applied', date: '2026-10-01', data: {} }] } } })
      save([], { ...DEFAULT_FIXED, followUpDue: { enabled: true, time: '09:00', zone: 'UTC' } })
      await engine().followUp()
    }, 'Follow-up due · Sent'],
  }

  it.each(Object.keys(cases))('%s', async (name) => {
    const [produce, shown] = cases[name]
    await produce()
    expect(readState().deliveries.telegram).toHaveLength(1)
    serve()
    const container = await openPanel()
    expect(container.textContent).toContain(shown)
  })
})

describe('what is already stored', () => {
  const store = (state) => {
    fs.mkdirSync(path.dirname(process.env.HOLOJOB_NOTIFICATION_STATE_FILE), { recursive: true })
    fs.writeFileSync(process.env.HOLOJOB_NOTIFICATION_STATE_FILE, JSON.stringify(state))
  }

  it('renders the file the live build wrote, with nothing edited', async () => {
    store({ version: 1, since: '2026-12-19T08:00:00.000Z', announced: [], timers: {}, sets: {}, deliveries: { telegram: [{ at: '2026-12-19T09:12:30.123Z', kind: 'test', id: null, outcome: 'sent', reason: null }] } })
    serve()
    const container = await openPanel()
    expect(container.textContent).toContain('Test · Sent')
  })

  it.each([
    ['fields missing or unreadable', { deliveries: { telegram: [{}, { at: 'yesterday' }, { at: 1e99, kind: 7, outcome: { a: 1 }, reason: ['x'] }, null, 'sent'] } }],
    ['a list that is not a list', { deliveries: { telegram: 'sent' } }],
    ['nothing of the right kind', { since: 5, announced: 'r1', timers: [1], sets: 'x', deliveries: [] }],
    ['not an object', null],
  ])('renders %s', async (_name, state) => {
    store(state)
    serve()
    await openPanel()
  })

  it.each([
    ['nothing but ok', { ok: true }],
    ['wrong kinds', { ok: true, notifications: 'x', fixed: { followUpDue: null }, deliveries: null, ready: null }],
  ])('offers no save for a server answer with %s', async (_name, body) => {
    serve(async () => ({ status: 200, body }))
    const container = await mount(createElement(NotificationsPanel))
    await until(() => errors.length || container.textContent.includes('could not be read'))
    expect(errors).toEqual([])
    expect(container.querySelector('button')).toBeNull()
  })

  it.each([
    ['null parts', { ok: true, notifications: [], fixed: { runEvents: null, followUpDue: null }, deliveries: null, ready: null }],
    ['half entries', { ok: true, notifications: [null, { id: 'n1' }, { id: 'n2', name: 'x', when: { type: 'run' }, channels: 'telegram' }], fixed: {}, deliveries: { telegram: [null] } }],
  ])('renders a server answer with %s', async (_name, body) => {
    serve(async () => ({ status: 200, body }))
    await openPanel()
  })

  it('keeps the engine working on a damaged file, and writes it back in shape', async () => {
    store({ since: '2026-11-20T11:00:00.000Z', announced: 'r0', sets: { bad: 5 }, timers: 'x', deliveries: { telegram: 'sent' } })
    expect(saveConfig({ notifications: [note()], fixed: DEFAULT_FIXED }).ok).toBe(true)
    const [{ id }] = JSON.parse(fs.readFileSync(process.env.HOLOJOB_NOTIFICATIONS_FILE)).notifications
    store({ since: '2026-11-20T11:00:00.000Z', announced: 'r0', sets: { [`${id}:telegram`]: { ids: 5 } }, timers: 'x', deliveries: { telegram: 'sent' } })
    await engine().lookAtRuns([{ runId: 'r1', status: 'ok', startedAt: new Date(NOW).toISOString(), finishedAt: new Date(NOW).toISOString() }])
    const written = JSON.parse(fs.readFileSync(process.env.HOLOJOB_NOTIFICATION_STATE_FILE))
    expect(written.announced).toEqual(['r1'])
    expect(written.deliveries.telegram.map((d) => d.outcome)).toEqual(['sent'])
    expect(written.timers).toEqual({})
  })
})

describe('Matches now', () => {
  const form = () => mount(createElement(NotificationForm, { draft: blankNotification(), onChange() {} }))

  it('shows the number the real routes give for the dialog\'s filter', async () => {
    const seen = new Date(NOW - 86400000).toISOString()
    const ad = { jobId: 'a', title: 'PM', company: 'Acme', location: 'Niš', site: 'linkedin', provider: 'jobspy', jobUrl: 'https://x.example/a', description: 'Ad text. '.repeat(20), isRemote: true, matchScore: 70, matchLabel: 'Good', priority: 'P1', applyRecommendation: 'Maybe', blockedBy: [], dataStatus: 'ok', jobopsScore: 90, datePosted: seen, firstSeen: seen }
    const row = { ...ad, salary: null, expiresAt: null, lastSeen: seen, closedAt: null, absentSince: null, class: 'found', reason: 'found', reasonCode: null, from: 'ledger', copyGroup: null, matchScore: null }
    fs.mkdirSync(path.join(root, 'data/jobs'), { recursive: true })
    fs.writeFileSync(path.join(root, 'data/jobs/scored_jobs.json'), JSON.stringify({ meta: { generatedAt: seen }, jobs: [ad] }))
    cutOver(root, 'scored_jobs')
    clearListIndex()
    const spawnFn = () => {
      const child = new EventEmitter()
      child.stdout = new EventEmitter()
      setImmediate(() => { child.stdout.emit('data', Buffer.from(JSON.stringify({ ok: true, meta: { filteredFile: 'ok', counts: {} }, rows: [row] }))); child.emit('close', 0) })
      return child
    }
    const settings = { minFitScore: 50, matchTarget: 3, activeWindowDays: 14 }
    const options = { root, spawnFn, ensureView: async () => {}, readSettings: async () => settings, now: () => NOW }
    matches = (query) => listMatches(query, options)
    let listed
    vi.stubGlobal('fetch', async (url, init = {}) => {
      const answer = url === '/api/jobs/list'
        ? await new Promise((resolve, reject) => {
          const req = new EventEmitter()
          Object.assign(req, { method: init.method, url, headers: {}, setEncoding() {}, resume() {} })
          const res = { statusCode: 200, setHeader() {}, end(text) { resolve({ status: this.statusCode, body: JSON.parse(text) }) } }
          handleJobsListRequest(req, res, '/api/jobs/list', { ...options, readPageSize: async () => 50, readWindowDays: async () => 14 }).catch(reject)
          setImmediate(() => { req.emit('data', Buffer.from(init.body)); req.emit('end') })
        })
        : await route(init.method, url, init.body)
      if (url === '/api/jobs/list') listed = answer.body
      return { ok: answer.status < 400, json: async () => answer.body }
    })
    const container = await form()
    await until(() => errors.length || container.textContent.includes('Matches now: 1'))
    await until(() => errors.length || listed)
    await act(async () => {}) // the filter panel takes the lists the route sent
    expect(listed.counts.facets).toMatchObject({ sites: ['linkedin'], providers: ['jobspy'], companyOptions: expect.any(Array), statusOptions: expect.any(Array) })
    expect(errors).toEqual([])
  })

  it.each([
    ['a refused filter', 400, { error: 'Unknown filter' }, 'not available (Unknown filter)'],
    ['an unreadable list', 503, { error: 'The Jobs list could not be read.' }, 'could not be read'],
    ['an error without words', 500, {}, 'Matches now: not available'],
    ['an answer without a number', 200, { ok: true }, 'Matches now: not available'],
  ])('shows %s', async (_name, status, body, shown) => {
    serve(async () => ({ status, body }))
    const container = await form()
    await until(() => errors.length || container.textContent.includes(shown))
    expect(errors).toEqual([])
    expect(container.textContent).not.toContain('undefined')
  })
})
