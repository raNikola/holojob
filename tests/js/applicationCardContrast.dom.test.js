// @vitest-environment jsdom
// Dark theme contrast of the Board card buttons (owner correction 2026-12-15): every light-theme colour a card button or its tooltip sets,
// on hover, focus and active as well as at rest, has its `dark:` pair, so no state turns light on a light text in the dark theme.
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
import { addDays } from '../../src/modules/applications/foldApplication.js'
import { todayLocal } from '../../src/modules/applications/localDay.js'
import { newRequestId } from '../../src/modules/applications/trackerController.js'

vi.mock('../../src/modules/jobs/pipelineRunner', () => ({ probePipelineApi: async () => ({ available: false }) }))
globalThis.IS_REACT_ACT_ENVIRONMENT = true

let dir
let server
let root
let container
beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'contrast-'))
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

const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 80)) })

describe('card buttons in both themes', () => {
  it('every colour class of a card button and its tooltip, in each state, has a dark: counterpart', async () => {
    await client.changeStages({ op: 'add', label: 'Interview' })
    const make = async (n, daysAgo) => {
      const jobId = crypto.createHash('sha256').update(`contrast-${n}`).digest('hex').slice(0, 16)
      const { application } = await client.createApplication({
        requestId: newRequestId(), jobId,
        posting: { jobId, title: 'Role', company: `Acme ${n}`, jobUrl: 'https://c.example/job' },
        attempt: { channel: 'company_site', channelDetail: '', applicationUrl: '', appliedDate: addDays(todayLocal(), -daysAgo), cv: { kind: 'unknown' } },
      })
      return application
    }
    const waiting = await make(1, 10) // no reply for 10 days: the bell and its tooltip
    const interviewing = await make(2, 1)
    await client.moveApplication(interviewing.id, { toStage: 'interview', interviewName: 'Technical', interviewAt: `${todayLocal()}T10:00` })
    await act(async () => { root.render(createElement(ApplicationBoard, { onOpenJob: () => true })) })
    await flush()
    // the cards show the bell, the Move button, Add round and the open button, plus the tooltips
    const cards = [waiting, interviewing].map((app) => document.body.querySelector(`[data-move-for="${app.id}"]`).closest('li'))
    expect(cards[0].querySelector('[data-reminder-for]')).not.toBeNull()
    expect([...cards[1].querySelectorAll('button')].some((b) => b.textContent === 'Add round')).toBe(true)
    const elements = cards.flatMap((card) => [...card.querySelectorAll('button, [role="tooltip"], [role="tooltip"] *')])
    expect(elements.length).toBeGreaterThanOrEqual(8)
    const COLOUR = /^((?:hover|focus|active|focus-visible):)?(bg|text|border)-(stone|amber|teal|red|white|black)/
    for (const el of elements) {
      const classes = [...el.classList]
      for (const cls of classes) {
        const m = COLOUR.exec(cls)
        if (!m) continue
        const [, state = '', kind] = m
        expect(classes.some((c) => c.startsWith(`dark:${state}${kind}-`)), `${el.tagName} ${el.className}: "${cls}" has no dark: pair`).toBe(true)
      }
    }
  })
})
