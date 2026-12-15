// @vitest-environment jsdom
// The Move icon on a Board card (owner correction 2026-12-15): a dialog with the active columns; Interview adds the round fields in the
// same dialog; moving by the dialog and by drag and drop write the same events.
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
import { todayLocal } from '../../src/modules/applications/localDay.js'
import { newRequestId } from '../../src/modules/applications/trackerController.js'

vi.mock('../../src/modules/jobs/pipelineRunner', () => ({ probePipelineApi: async () => ({ available: false }) }))
globalThis.IS_REACT_ACT_ENVIRONMENT = true

let dir
let server
let root
let container
let moveBodies
const id16 = (n) => crypto.createHash('sha256').update(`move-${n}`).digest('hex').slice(0, 16)
const cache = () => client.getApplicationsState()

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'movedlg-'))
  moveBodies = []
  server = http.createServer(async (req, res) => {
    if (!(await store.handleApplicationsRequest(req, res, req.url.split('?')[0], { root: dir, now: () => new Date() }))) { res.statusCode = 418; res.end() }
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  // every /move request body the browser sends is recorded, so both paths can be compared
  const recordingFetch = (url, init) => {
    if (String(url).endsWith('/move')) moveBodies.push(JSON.parse(init.body))
    return globalThis.fetch(url, init)
  }
  client.configureClient({ base: `http://127.0.0.1:${server.address().port}`, ensure: async () => true, fetch: recordingFetch })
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

async function apply(n) {
  const jobId = id16(n)
  const { application } = await client.createApplication({
    requestId: newRequestId(), jobId,
    posting: { jobId, title: `Role ${n}`, company: `Company ${n}`, jobUrl: `https://c${n}.example/job` },
    attempt: { channel: 'company_site', channelDetail: '', applicationUrl: '', appliedDate: todayLocal(), cv: { kind: 'unknown' } },
  })
  return application
}
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 80)) })
const click = async (el) => { await act(async () => { el.click() }); await flush() }
const change = (el, value) => act(async () => {
  const proto = el.tagName === 'SELECT' ? window.HTMLSelectElement.prototype : window.HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value)
  el.dispatchEvent(new window.Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }))
})
const q = (sel) => document.body.querySelector(sel)
const dialog = () => q('[role="dialog"]')
const dialogButton = (text) => [...dialog().querySelectorAll('button')].find((b) => b.textContent.trim() === text)
const moveButton = (id) => q(`[data-move-for="${id}"]`)
const showBoard = async () => { await act(async () => { root.render(createElement(ApplicationBoard, { onOpenJob: () => true })) }); await flush() }
const events = (id) => cache().store.applications[id].events.map((e) => ({ type: e.type, data: e.data }))

async function drop(id, columnLabel) {
  const dt = { data: {}, setData(k, v) { this.data[k] = v }, getData(k) { return this.data[k] }, effectAllowed: '', dropEffect: '' }
  const fire = (el, type) => act(async () => {
    const ev = new window.Event(type, { bubbles: true, cancelable: true })
    ev.dataTransfer = dt
    el.dispatchEvent(ev)
  })
  const card = moveButton(id).closest('li')
  await fire(card, 'dragstart')
  const column = q(`section[aria-label="${columnLabel}"]`)
  await fire(column, 'dragover')
  await fire(column, 'drop')
  await flush()
}

describe('the Move icon and dialog', () => {
  it('every active card has a Move button named "Move"; it opens a dialog titled with the company', async () => {
    const a = await apply(1)
    const b = await apply(2)
    await showBoard()
    for (const app of [a, b]) {
      expect(moveButton(app.id).getAttribute('aria-label')).toBe('Move')
      expect(moveButton(app.id).textContent).toBe('')
    }
    await click(moveButton(a.id))
    expect(dialog().querySelector('h2').textContent).toBe('Company 1')
  })

  it('lists only the board\'s columns: not the card\'s own, not a removed one', async () => {
    const a = await apply(3)
    await client.changeStages({ op: 'retire', key: 'onsite' })
    await showBoard()
    await click(moveButton(a.id))
    const options = [...dialog().querySelectorAll('select option')].map((o) => o.textContent)
    expect(options).toEqual(['Choose a column…', 'Screen', 'Tech', 'Offer', 'Rejected', 'Ghosted'])
    expect(options).not.toContain('Onsite')
    expect(options).not.toContain('Applied')
    expect(dialogButton('Move').disabled).toBe(true)
  })

  it('a plain column moves with one click and the dialog closes; Cancel writes nothing; focus returns to the card\'s Move button', async () => {
    const a = await apply(4)
    await showBoard()
    await click(moveButton(a.id))
    await click(dialogButton('Cancel'))
    expect(dialog()).toBeNull()
    expect(moveBodies).toEqual([])
    expect(document.activeElement).toBe(moveButton(a.id))
    await click(moveButton(a.id))
    await change(q('#move-dialog-column'), 'tech')
    expect(q('#move-round-name')).toBeNull()
    await click(dialogButton('Move'))
    expect(dialog()).toBeNull()
    expect(moveBodies).toEqual([{ toStage: 'tech' }])
    expect(events(a.id).at(-1)).toEqual({ type: 'stage_changed', data: { stage: 'tech' } })
    expect(document.activeElement).toBe(moveButton(a.id))
  })

  describe('into Interview', () => {
    beforeEach(async () => { await client.changeStages({ op: 'add', label: 'Interview' }) })

    it('shows the round fields in the same dialog and keeps Move disabled until the name and the date and time are set', async () => {
      const a = await apply(5)
      await showBoard()
      await click(moveButton(a.id))
      await change(q('#move-dialog-column'), 'interview')
      expect(document.body.querySelectorAll('[role="dialog"]').length).toBe(1)
      expect(q('#move-round-name')).not.toBeNull()
      expect(q('#move-round-at')).not.toBeNull()
      expect(dialogButton('Move').disabled).toBe(true)
      await change(q('#move-round-at'), '2026-12-20T14:30')
      expect(dialogButton('Move').disabled).toBe(true)
      await change(q('#move-round-name'), 'Custom')
      expect(q('#move-round-custom')).not.toBeNull()
      await change(q('#move-round-name'), 'Technical')
      expect(dialogButton('Move').disabled).toBe(false)
      await change(q('#move-dialog-column'), 'tech')
      expect(q('#move-round-name')).toBeNull()
      expect(dialogButton('Move').disabled).toBe(false)
    })

    it('the dialog and a drop write the same request and the same events', async () => {
      const viaDialog = await apply(6)
      const viaDrop = await apply(7)
      await showBoard()
      await click(moveButton(viaDialog.id))
      await change(q('#move-dialog-column'), 'interview')
      await change(q('#move-round-name'), 'Technical')
      await change(q('#move-round-at'), '2026-12-20T14:30')
      await click(dialogButton('Move'))
      await drop(viaDrop.id, 'Interview')
      expect(dialog().querySelector('h2').textContent).toBe('First interview round')
      await change(q('#interview-round-name'), 'Technical')
      await change(q('#interview-round-at'), '2026-12-20T14:30')
      await click(dialogButton('Move'))
      expect(moveBodies).toHaveLength(2)
      expect(moveBodies[0]).toEqual(moveBodies[1])
      expect(moveBodies[0]).toEqual({ toStage: 'interview', interviewName: 'Technical', interviewAt: '2026-12-20T14:30' })
      expect(events(viaDialog.id).slice(-2)).toEqual(events(viaDrop.id).slice(-2))
      expect(events(viaDialog.id).slice(-2).map((e) => e.type)).toEqual(['stage_changed', 'interview_set'])
    })
  })
})
