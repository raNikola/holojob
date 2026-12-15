// @vitest-environment jsdom
// The Applications page after the owner's correction of 2026-12-14: tabs in the page header, a reminder button only on a card that has a
// reminder, and the dialog's actions writing the same events the old Due now rows wrote.
import { createElement, act } from 'react'
import { createRoot } from 'react-dom/client'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as store from '../../scripts/application-store.js'
import * as client from '../../src/modules/applications/applicationsClient.js'
import ApplicationBoard from '../../src/components/applications/ApplicationBoard.jsx'
import ApplicationHome from '../../src/components/applications/ApplicationHome.jsx'
import ReminderDialog, { hasReminder } from '../../src/components/applications/ReminderDialog.jsx'
import { HeaderSlotContext } from '../../src/components/layout/HeaderSlot.jsx'
import { addDays, foldApplication } from '../../src/modules/applications/foldApplication.js'
import { buildBoard } from '../../src/modules/applications/boardModel.js'
import { nextAction } from '../../src/modules/applications/nudges.js'
import { nowLocal, todayLocal } from '../../src/modules/applications/localDay.js'
import { defaultSettings } from '../../src/modules/applications/stageRegistry.js'
import { newRequestId } from '../../src/modules/applications/trackerController.js'

vi.mock('../../src/modules/jobs/pipelineRunner', () => ({ probePipelineApi: async () => ({ available: false }) }))

globalThis.IS_REACT_ACT_ENVIRONMENT = true

let dir
let server
let root
let container
const today = () => todayLocal()
const id16 = (n) => crypto.createHash('sha256').update(`reminder-${n}`).digest('hex').slice(0, 16)
const cache = () => client.getApplicationsState()

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reminder-'))
  server = http.createServer(async (req, res) => {
    if (!(await store.handleApplicationsRequest(req, res, req.url.split('?')[0], { root: dir, now: () => new Date() }))) { res.statusCode = 418; res.end() }
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  client.configureClient({ base: `http://127.0.0.1:${server.address().port}`, ensure: async () => true })
  await client.refreshApplications()
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(async () => {
  act(() => root.unmount())
  container.remove()
  client.configureClient()
  await new Promise((resolve) => server.close(resolve))
  fs.rmSync(dir, { recursive: true, force: true })
})

async function apply(n, daysAgo) {
  const jobId = id16(n)
  const { application } = await client.createApplication({
    requestId: newRequestId(),
    jobId,
    posting: { jobId, title: `Role ${n}`, company: `Company ${n}`, jobUrl: `https://c${n}.example/job` },
    attempt: { channel: 'company_site', channelDetail: '', applicationUrl: '', appliedDate: addDays(today(), -daysAgo), cv: { kind: 'unknown' } },
  })
  return application
}
const entryOf = (appId) => {
  const app = cache().store.applications[appId]
  return { appId, jobId: app.posting.jobId, company: app.posting.company, title: app.posting.title, ...nextAction(app, nowLocal(), cache().settings) }
}
const eventsOf = (appId) => cache().store.applications[appId].events.map((e) => e.type)
const buttonByText = (text) => [...document.body.querySelectorAll('button')].find((b) => b.textContent === text)
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 60)) })
const click = async (el) => { await act(async () => { el.click() }); await flush() }

describe('the page header', () => {
  it('Board, Statistics and All records are in the header slot, next to the title, not in the page body', async () => {
    const slot = document.createElement('div')
    document.body.appendChild(slot)
    await act(async () => {
      root.render(createElement(HeaderSlotContext.Provider, { value: slot }, createElement(ApplicationHome)))
    })
    await flush()
    const tabs = [...slot.querySelectorAll('[role="tab"]')].map((t) => t.textContent)
    expect(tabs).toEqual(['Board', 'Statistics', 'All records'])
    expect(container.querySelector('[role="tablist"]')).toBeNull()
    slot.remove()
  })
})

describe('the reminder button on a card', () => {
  it('shows only on a card whose next action is due; not on a fresh, a closed or a waiting card', async () => {
    const due = await apply(1, 10) // no reply for 10 days (N1)
    const fresh = await apply(2, 0)
    const closed = await apply(3, 10)
    await client.moveApplication(closed.id, { toStage: 'rejected' })
    await act(async () => { root.render(createElement(ApplicationBoard, { onOpenJob: () => true })) })
    await flush()
    const shown = [...document.body.querySelectorAll('[data-reminder-for]')].map((b) => b.dataset.reminderFor)
    expect(shown).toEqual([due.id])
    expect(fresh.id).not.toBe(due.id)
  })

  it('is the bell alone: no text, named "Reminder", and its tooltip carries the reason in the project\'s own (themeable) tooltip', async () => {
    const due = await apply(7, 10)
    await act(async () => { root.render(createElement(ApplicationBoard, { onOpenJob: () => true })) })
    await flush()
    const bell = document.body.querySelector(`[data-reminder-for="${due.id}"]`)
    expect(bell.textContent).toBe('')
    expect(bell.getAttribute('aria-label')).toBe('Reminder')
    expect(bell.querySelector('svg')).not.toBeNull()
    expect(bell.hasAttribute('title')).toBe(false)
    const tip = bell.closest('span').querySelector('[role="tooltip"]')
    expect(tip.textContent).toContain('Reminder')
    expect(tip.textContent).toContain('No reply in 10 days')
  })

  it('with the reminders switch off, no card has one', async () => {
    await apply(4, 10)
    const settings = { ...defaultSettings(), followUpReminders: false }
    const board = buildBoard(cache().store, settings, nowLocal())
    const cards = board.columns.flatMap((c) => c.cards)
    expect(cards.length).toBe(1)
    expect(cards.some(hasReminder)).toBe(false)
    // the same card with the switch on has one
    expect(buildBoard(cache().store, defaultSettings(), nowLocal()).columns.flatMap((c) => c.cards).every(hasReminder)).toBe(true)
  })

  it('a "Next: [round]" or waiting state has none', () => {
    expect(hasReminder({ next: { state: 'upcoming', label: 'Next: Technical on 2026-12-20 14:30' } })).toBe(false)
    expect(hasReminder({ next: { state: 'waiting', label: 'Waiting for response' } })).toBe(false)
    expect(hasReminder({ next: null })).toBe(false)
  })

  it('opens a dialog titled with the company and the reason; a saved action closes it and the focus goes back to the card', async () => {
    const app = await apply(5, 10)
    await act(async () => { root.render(createElement(ApplicationBoard, { onOpenJob: () => true })) })
    await flush()
    await click(document.body.querySelector('[data-reminder-for]'))
    expect(document.body.querySelector('#reminder-dialog-title').textContent).toBe('Company 5 · No reply in 10 days')
    await click(buttonByText('Not needed'))
    await flush()
    expect(document.body.querySelector('#reminder-dialog-title')).toBeNull()
    expect(eventsOf(app.id)).toContain('nudge_dismissed')
    expect(document.body.querySelector('[data-reminder-for]')).toBeNull()
    expect(document.activeElement).toBe(document.body.querySelector(`[data-card-open="${app.id}"]`))
  })
})

describe('the dialog writes the events the Due now rows wrote', () => {
  const open = async (appId, onWritten = vi.fn()) => {
    await act(async () => { root.render(createElement(ReminderDialog, { entry: entryOf(appId), today: today(), onWritten, onClose: vi.fn() })) })
    return onWritten
  }

  it('Sent records message_sent', async () => {
    const app = await apply(6, 10)
    await open(app.id)
    await click(buttonByText('Sent'))
    expect(eventsOf(app.id).at(-1)).toBe('message_sent')
  })

  it('Not needed records nudge_dismissed, nothing as sent', async () => {
    const app = await apply(7, 10)
    await open(app.id)
    await click(buttonByText('Not needed'))
    const events = eventsOf(app.id)
    expect(events.at(-1)).toBe('nudge_dismissed')
    expect(events).not.toContain('message_sent')
  })

  it('Snooze with the chosen date records nudge_snoozed for the rule', async () => {
    const app = await apply(8, 10)
    await open(app.id)
    await click(buttonByText('Snooze'))
    const event = cache().store.applications[app.id].events.at(-1)
    expect(event.type).toBe('nudge_snoozed')
    expect(event.data).toEqual({ rule: 'N1', until: addDays(today(), 3) })
  })

  it('Mark as ghosted sets the Ghosted outcome, and the saved answer is what the follow-up email notice reads', async () => {
    const app = await apply(9, 40)
    const onWritten = await open(app.id)
    expect(entryOf(app.id).ghostCheck).toBeTruthy()
    await click(buttonByText('Mark as ghosted'))
    expect(foldApplication(cache().store.applications[app.id]).outcome).toBe('ghosted')
    expect(onWritten).toHaveBeenCalledTimes(1)
    expect(onWritten.mock.calls[0][0].event.data.outcome).toBe('ghosted')
  })

  it('a due follow-up date has Done (follow_up_done)', async () => {
    const app = await apply(10, 1)
    await client.addEvent(app.id, { type: 'follow_up_set', data: { dueDate: today() } })
    expect(entryOf(app.id).rule).toBe('N0')
    await open(app.id)
    await click(buttonByText('Done'))
    expect(eventsOf(app.id).at(-1)).toBe('follow_up_done')
  })
})
