// @vitest-environment jsdom
// Settings > Applications: switches and numbers edit a draft; one Save writes them once; tracking off greys the rest.
import { createElement, act } from 'react'
import { createRoot } from 'react-dom/client'
import crypto from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import * as store from '../../scripts/application-store.js'
import * as client from '../../src/modules/applications/applicationsClient.js'
import ApplicationSettingsPanel from '../../src/components/settings/ApplicationSettingsPanel.jsx'
import { defaultSettings } from '../../src/modules/applications/stageRegistry.js'
import { ToastProvider } from '../../src/context/ToastContext.jsx'
import { readApplicationSettingsDocument } from '../../scripts/master-store.js'
import { cutOver } from './db/cutOver.js'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

let root
let server
let container
let reactRoot
let posts
const settingsFile = () => path.join(root, 'data/applications/settings.json')
const saved = () => readApplicationSettingsDocument(root) ?? {}
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)) })

beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'apppanel-'))
  posts = []
  server = http.createServer(async (req, res) => {
    if (req.method === 'POST') posts.push(req.url)
    if (!(await store.handleApplicationsRequest(req, res, req.url.split('?')[0], { root }))) { res.statusCode = 418; res.end() }
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  client.configureClient({ base: `http://127.0.0.1:${server.address().port}`, ensure: async () => true })
  await client.refreshApplications()
  container = document.createElement('div')
  document.body.appendChild(container)
  reactRoot = createRoot(container)
  await act(async () => { reactRoot.render(createElement(ToastProvider, null, createElement(ApplicationSettingsPanel))) })
  await settle()
})

afterEach(async () => {
  await act(async () => reactRoot.unmount())
  container.remove()
  client.configureClient()
  await new Promise((resolve) => server.close(resolve))
  fs.rmSync(root, { recursive: true, force: true })
})

const box = (label) => [...container.querySelectorAll('label')].find((l) => l.textContent.includes(label)).querySelector('input')
const num = (key) => container.querySelector(`#day-setting-${key}`)
const button = (text) => [...container.querySelectorAll('button')].find((b) => b.textContent.trim() === text)
async function type(input, value) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const click = (el) => act(async () => { el.click() })

describe('draft and Save', () => {
  it('a click or typing writes nothing; Save writes every change in one request; Save is disabled until something changed', async () => {
    expect(button('Save').disabled).toBe(true)
    await click(box('Follow-up reminders'))
    await type(num('closedAfterDays'), '12')
    await type(num('reminderGhostDays'), '40')
    expect(posts).toEqual([])
    expect(saved().followUpReminders).toBeUndefined()
    expect(button('Save').disabled).toBe(false)
    await click(button('Save'))
    await settle()
    expect(posts).toEqual(['/api/applications/settings'])
    expect(saved()).toMatchObject({ followUpReminders: false, closedAfterDays: 12, reminderGhostDays: 40 })
    expect(button('Save').disabled).toBe(true)
  })

  it('changing a value back to the saved one is not a change; an out-of-range number cannot be saved', async () => {
    await click(box('Follow-up reminders'))
    await click(box('Follow-up reminders'))
    expect(button('Save').disabled).toBe(true)
    await type(num('closedAfterDays'), '9999')
    expect(button('Save').disabled).toBe(true)
    await type(num('closedAfterDays'), '')
    expect(button('Save').disabled).toBe(true)
  })
})

describe('what is disabled', () => {
  it('tracking off in the draft greys everything else at once, before Save; on again restores it with the drafted values', async () => {
    await type(num('closedAfterDays'), '20')
    await click(box('Application tracking'))
    for (const el of [box('Follow-up reminders'), num('closedAfterDays'), num('reminderGhostDays'), container.querySelector('input[aria-label="New column name"]'), button('Add column'), button('Remove')]) {
      expect(el.disabled).toBe(true)
    }
    expect(container.querySelector('input[aria-label="New column name"]')).not.toBeNull()
    await click(box('Application tracking'))
    expect(box('Follow-up reminders').disabled).toBe(false)
    expect(num('closedAfterDays').disabled).toBe(false)
    expect(num('closedAfterDays').value).toBe('20')
    expect(posts).toEqual([])
  })

  it('reminders off greys only the ghost-days number', async () => {
    await click(box('Follow-up reminders'))
    expect(num('reminderGhostDays').disabled).toBe(true)
    expect(num('closedAfterDays').disabled).toBe(false)
  })

  it('saving tracking off keeps the saved numbers and columns, and switching it on again restores them', async () => {
    await type(num('reminderGhostDays'), '45')
    await click(button('Save'))
    await settle()
    await click(box('Application tracking'))
    await click(button('Save'))
    await settle()
    expect(saved()).toMatchObject({ trackingEnabled: false, reminderGhostDays: 45 })
    await click(box('Application tracking'))
    await click(button('Save'))
    await settle()
    expect(saved()).toMatchObject({ trackingEnabled: true, reminderGhostDays: 45 })
    expect(num('reminderGhostDays').value).toBe('45')
  })
})

describe('Interview stage', () => {
  it('has Rename and Move but no Remove; the other columns keep Remove; the server still refuses to retire it', async () => {
    await act(async () => { await client.changeStages({ op: 'add', label: 'Interview' }) })
    await settle()
    const row = container.querySelector('input[aria-label="Name of the Interview column"]').closest('li')
    const names = [...row.querySelectorAll('button')].map((b) => b.textContent.trim() || b.getAttribute('aria-label'))
    expect(names).toEqual(expect.arrayContaining(['Rename', 'Move Interview up', 'Move Interview down']))
    expect(names).not.toContain('Remove')
    const screenRow = container.querySelector('input[aria-label="Name of the Screen column"]').closest('li')
    expect([...screenRow.querySelectorAll('button')].map((b) => b.textContent.trim())).toContain('Remove')
    await expect(client.changeStages({ op: 'retire', key: 'interview' })).rejects.toMatchObject({ status: 400 })
  })
})

describe('delete a removed column', () => {
  const trash = (label) => [...container.querySelectorAll('li')].find((li) => li.textContent.includes(label) && li.querySelector('button[aria-label="Delete column permanently"]'))?.querySelector('button[aria-label="Delete column permanently"]')
  const dialogButton = (text) => [...document.body.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent.trim() === text)
  const retireOnDisk = (key) => {
    const raw = readApplicationSettingsDocument(root) ?? defaultSettings()
    raw.stages.work.find((s) => s.key === key).retired = true
    fs.mkdirSync(path.dirname(settingsFile()), { recursive: true })
    fs.writeFileSync(settingsFile(), JSON.stringify(raw))
    cutOver(root)
  }

  it('an empty removed column has a trash icon; a click asks first; Cancel changes nothing; Delete permanently writes and the row goes', async () => {
    await act(async () => { await client.changeStages({ op: 'retire', key: 'onsite' }) })
    await settle()
    expect(trash('Onsite')).toBeTruthy()
    expect(trash('Onsite').textContent.trim()).toBe('')
    await click(trash('Onsite'))
    expect(document.body.querySelector('[role="dialog"]').textContent).toContain('permanently')
    await click(dialogButton('Cancel'))
    expect(document.body.querySelector('[role="dialog"]')).toBeNull()
    expect(saved().stages.work.some((s) => s.key === 'onsite')).toBe(true)
    await click(trash('Onsite'))
    await click(dialogButton('Delete permanently'))
    await settle()
    expect(saved().stages.work.some((s) => s.key === 'onsite')).toBe(false)
    expect(saved().stages.deleted).toEqual([{ key: 'onsite', label: 'Onsite' }])
    expect(trash('Onsite')).toBeUndefined()
  })

  it('a removed column that holds an application shows "Move the cards to another active column first." and is not deleted', async () => {
    const jobId = 'a1b2c3d4e5f60718'
    const { application } = await client.createApplication({
      requestId: crypto.randomUUID(), jobId,
      posting: { jobId, title: 'Role', company: 'Acme', jobUrl: 'https://c.example/job' },
      attempt: { channel: 'company_site', channelDetail: '', applicationUrl: '', appliedDate: '2026-12-01', cv: { kind: 'unknown' } },
    })
    await client.moveApplication(application.id, { toStage: 'onsite' })
    retireOnDisk('onsite')
    await act(async () => { await client.refreshApplications() })
    await settle()
    await click(trash('Onsite'))
    expect(document.body.querySelector('[role="dialog"]')).toBeNull()
    expect(container.textContent).toContain('Move the cards to another active column first.')
    expect(posts.filter((u) => u.endsWith('/settings/stages'))).toEqual([])
    expect(saved().stages.work.some((s) => s.key === 'onsite')).toBe(true)
  })

  it('the Interview column can be neither removed nor deleted', async () => {
    await act(async () => { await client.changeStages({ op: 'add', label: 'Interview' }) })
    await expect(client.changeStages({ op: 'retire', key: 'interview' })).rejects.toMatchObject({ status: 400 })
    await expect(client.changeStages({ op: 'delete', key: 'interview' })).rejects.toMatchObject({ status: 400 })
  })
})
