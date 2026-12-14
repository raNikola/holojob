import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import * as store from '../../scripts/application-store.js'
import * as client from '../../src/modules/applications/applicationsClient.js'
import { foldApplication } from '../../src/modules/applications/foldApplication.js'
import { boardFootnote, buildBoard, dropDecision, moveChoices, moveDialogChoices, moveDialogReady, moveDialogWrite } from '../../src/modules/applications/boardModel.js'
import { applicationStatistics, columnByJobId, median, stageFilterOptions, weekStart } from '../../src/modules/applications/applicationStatistics.js'
import { followUpNoticeFor } from '../../src/modules/applications/outcomeNotice.js'
import { boardColumn, closedAfterDays, defaultSettings } from '../../src/modules/applications/stageRegistry.js'
import { newRequestId } from '../../src/modules/applications/trackerController.js'

const id16 = (n) => crypto.createHash('sha256').update(`board-${n}`).digest('hex').slice(0, 16)
let root
let server
let clock
const now = () => clock
const cache = () => client.getApplicationsState()

beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'board-'))
  clock = new Date('2026-11-03T10:00:00.000Z')
  server = http.createServer(async (req, res) => {
    if (!(await store.handleApplicationsRequest(req, res, req.url.split('?')[0], { root, now }))) { res.statusCode = 418; res.end() }
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  client.configureClient({ base: `http://127.0.0.1:${server.address().port}`, ensure: async () => true })
  await client.refreshApplications()
})

afterEach(async () => {
  client.configureClient()
  await new Promise((resolve) => server.close(resolve))
  fs.rmSync(root, { recursive: true, force: true })
})

async function apply(n, { appliedDate = '2026-10-20', channel = 'company_site', cv } = {}) {
  const jobId = id16(n)
  const { application } = await client.createApplication({
    requestId: newRequestId(),
    jobId,
    posting: { jobId, title: `Role ${n}`, company: `Company ${n}`, jobUrl: `https://c${n}.example/job` },
    attempt: { channel, channelDetail: '', applicationUrl: '', appliedDate, cv: cv ?? { kind: 'unknown' } },
  })
  return application
}
const move = (app, toStage) => client.moveApplication(app.id, { toStage })
const board = (today = '2026-11-03') => buildBoard(cache().store, cache().settings, today)
const column = (b, key) => b.columns.find((c) => c.key === key)

describe('board model', () => {
  it('has Applied, the registry stages in order, then Rejected and Ghosted', () => {
    expect(board().columns.map((c) => c.label)).toEqual(['Applied', 'Screen', 'Tech', 'Onsite', 'Offer', 'Rejected', 'Ghosted'])
  })

  it('puts a new application in Applied with its days in stage, longest wait first', async () => {
    const a = await apply(1, { appliedDate: '2026-10-30' })
    await apply(2, { appliedDate: '2026-10-01' })
    const cards = column(board(), 'applied').cards
    expect(cards.map((c) => [c.company, c.days, c.stale])).toEqual([['Company 2', 33, true], ['Company 1', 4, false]])
    expect(cards[1]).toMatchObject({ appId: a.id, title: 'Role 1', jobId: id16(1) })
  })

  it('moves a card through the existing /move route and the cache follows', async () => {
    const a = await apply(1)
    await move(a, 'tech')
    expect(column(board(), 'tech').cards.map((c) => c.appId)).toEqual([a.id])
    expect(column(board(), 'applied').cards).toEqual([])
    await move(a, 'rejected')
    expect(column(board(), 'rejected').cards).toHaveLength(1)
    expect(foldApplication(cache().store.applications[a.id]).stage).toBe('tech')
  })

  it('leaves the card where it was when the server refuses, and the cache unchanged', async () => {
    const a = await apply(1)
    const before = JSON.stringify(cache().store)
    await expect(move(a, 'nowhere')).rejects.toMatchObject({ status: 400 })
    expect(JSON.stringify(cache().store)).toBe(before)
    expect(column(board(), 'applied').cards).toHaveLength(1)
  })

  it('offers every column but its own', () => {
    const settings = defaultSettings()
    expect(moveChoices(settings, 'tech').map((o) => o.value)).toEqual(['applied', 'screen', 'onsite', 'offer', 'rejected', 'ghosted'])
    expect(moveChoices(settings, 'tech').find((o) => o.value === 'screen').label).toBe('Screen')
  })

  it('counts closed outcomes and unfiled cards in a footnote, and hides voided ones', async () => {
    const a = await apply(1)
    const b = await apply(2)
    const c = await apply(3)
    await client.addEvent(a.id, { type: 'outcome_set', date: '2026-11-02', data: { outcome: 'withdrawn' } })
    await client.addEvent(b.id, { type: 'application_voided', date: '2026-11-02', data: { reason: 'test' } })
    const out = board()
    expect(out).toMatchObject({ closed: 1, unfiled: 0, total: 2 })
    expect(boardFootnote(out)).toBe('')
    expect(column(out, 'applied').cards.map((x) => x.appId)).toEqual([c.id])
    // an application on a stage the registry no longer shows is unfiled, not lost
    const retired = { ...defaultSettings(), stages: { work: defaultSettings().stages.work.map((s) => (s.key === 'screen' ? { ...s, retired: true } : s)) } }
    await move(c, 'screen')
    const withRetired = buildBoard(cache().store, retired, '2026-11-03')
    expect(withRetired.unfiled).toBe(1)
    expect(boardFootnote(withRetired)).toBe('1 unfiled')
    expect(boardColumn(foldApplication(cache().store.applications[c.id]), retired)).toBe('unfiled')
  })

  it('a renamed column shows the new label with the same cards', async () => {
    const a = await apply(1)
    await move(a, 'tech')
    await store.changeStageRegistry(root, { op: 'rename', key: 'tech', label: 'Technical Interview' }, { now })
    await client.refreshApplications()
    const col = column(board(), 'tech')
    expect(col.label).toBe('Technical Interview')
    expect(col.cards).toHaveLength(1)
  })
})

describe('statistics', () => {
  it('says nothing is measured for an empty store', () => {
    const stats = applicationStatistics({ applications: {} }, defaultSettings(), '2026-11-03')
    expect(stats).toMatchObject({ total: 0, open: 0, perStage: [], perWeek: [], medianDaysInStage: [], outcomes: [] })
  })

  it('counts per stage, channel, CV, outcome and week from the store only', async () => {
    const cvA = { kind: 'external', label: 'PM CV' }
    const a = await apply(1, { appliedDate: '2026-10-19', channel: 'referral', cv: cvA })
    const b = await apply(2, { appliedDate: '2026-10-21', channel: 'referral', cv: cvA })
    const c = await apply(3, { appliedDate: '2026-11-02', channel: 'job_board' })
    await move(a, 'tech')
    await client.addEvent(b.id, { type: 'outcome_set', date: '2026-10-28', data: { outcome: 'rejected' } })
    const stats = applicationStatistics(cache().store, cache().settings, '2026-11-03')
    expect(stats).toMatchObject({ total: 3, open: 2 })
    expect(stats.perStage.map((r) => [r.label, r.count])).toEqual([['Applied', 1], ['Tech', 1], ['Rejected', 1]])
    expect(stats.perChannel.map((r) => [r.label, r.count])).toEqual([['Referral', 2], ['Job board', 1]])
    expect(stats.perCv).toEqual([{ key: 'external:PM CV', label: 'PM CV', count: 2 }])
    expect(stats.outcomes.map((r) => [r.label, r.count])).toEqual([['Rejected', 1]])
    expect(stats.perWeek).toEqual([{ week: '2026-10-19', count: 2 }, { week: '2026-10-26', count: 0 }, { week: '2026-11-02', count: 1 }])
    expect(stats.missing).toEqual({ appliedDate: 0, channel: 0, cv: 1, stageDates: 0 })
    expect(c.id).toBeTruthy()
  })

  it('computes the median days per stage over every spell, running ones up to today', async () => {
    const a = await apply(1, { appliedDate: '2026-10-01' })
    const b = await apply(2, { appliedDate: '2026-10-10' })
    await client.addEvent(a.id, { type: 'stage_changed', date: '2026-10-05', data: { stage: 'tech' } }) // applied 4 days
    await client.addEvent(b.id, { type: 'stage_changed', date: '2026-10-20', data: { stage: 'tech' } }) // applied 10 days
    const stats = applicationStatistics(cache().store, cache().settings, '2026-11-03')
    expect(stats.medianDaysInStage.find((r) => r.key === 'applied')).toMatchObject({ median: 7, spells: 2 })
    // tech: a is 29 days in (running), b is 14 days in
    expect(stats.medianDaysInStage.find((r) => r.key === 'tech')).toMatchObject({ median: 21.5, spells: 2 })
  })

  it('does not count a voided application anywhere, and reports a missing date instead of guessing', async () => {
    const a = await apply(1)
    await apply(2)
    await client.addEvent(a.id, { type: 'application_voided', date: '2026-11-01', data: { reason: 'test' } })
    const undated = structuredClone(cache().store)
    undated.applications[Object.keys(undated.applications)[1]].attempt.appliedDate = null
    const stats = applicationStatistics(undated, cache().settings, '2026-11-03')
    expect(stats.total).toBe(1)
    expect(stats.perWeek).toEqual([])
    expect(stats.missing.appliedDate).toBe(1)
    expect(stats.missing.stageDates).toBe(1)
    expect(stats.medianDaysInStage).toEqual([])
  })

  it('weeks start on Monday and the median handles even and empty lists', () => {
    expect(weekStart('2026-11-01')).toBe('2026-10-26') // a Sunday
    expect(weekStart('2026-11-02')).toBe('2026-11-02')
    expect(median([])).toBeNull()
    expect(median([1, 4])).toBe(2.5)
    expect(median([3, 1, 2])).toBe(2)
  })
})

describe('stage filter', () => {
  it('offers only stages that hold an application and maps each job to its column', async () => {
    const a = await apply(1)
    const b = await apply(2)
    await apply(3)
    await move(a, 'tech')
    await client.addEvent(b.id, { type: 'application_voided', date: '2026-11-01', data: { reason: 'test' } })
    const { store: s, settings } = cache()
    expect(stageFilterOptions(s, settings).map((o) => o.value)).toEqual(['applied', 'tech'])
    const columns = columnByJobId(s, settings)
    expect(columns.get(id16(1))).toBe('tech')
    expect(columns.get(id16(2))).toBeNull()
    expect(columns.get(id16(3))).toBe('applied')
  })
})

describe('dropDecision (drag and drop on the board)', () => {
  const settings = defaultSettings()
  const card = { appId: 'a1', column: 'applied' }
  const targets = moveChoices(settings, 'applied').map((o) => o.value)

  it('a drop on another column is a move to that stage', () => {
    for (const key of targets) expect(dropDecision(settings, card, key)).toEqual({ action: 'move', toStage: key })
    expect(targets).toContain('rejected')
    expect(targets).toContain('ghosted')
  })

  it('the same column is a no-op', () => {
    expect(dropDecision(settings, card, 'applied')).toEqual({ action: 'none', reason: 'same-column' })
  })

  it('moving out of a closed column is allowed like the select, and into the same one is not', () => {
    const closed = { appId: 'a2', column: 'rejected' }
    expect(dropDecision(settings, closed, 'applied')).toEqual({ action: 'move', toStage: 'applied' })
    expect(dropDecision(settings, closed, 'rejected').action).toBe('none')
  })

  it('refuses a column the move rules do not offer', () => {
    expect(dropDecision(settings, card, 'withdrawn')).toEqual({ action: 'none', reason: 'not-a-target' })
    expect(dropDecision(settings, card, 'no-such-stage').reason).toBe('not-a-target')
  })

  it('refuses while the card is moving or tracking is off', () => {
    expect(dropDecision(settings, card, 'rejected', { busy: true })).toEqual({ action: 'none', reason: 'busy' })
    expect(dropDecision(settings, card, 'rejected', { trackingEnabled: false })).toEqual({ action: 'none', reason: 'tracking-off' })
  })

  it('nothing dragged is a no-op', () => {
    expect(dropDecision(settings, null, 'rejected').action).toBe('none')
  })

  it('offers exactly the targets of the Move to select', () => {
    for (const col of ['applied', 'rejected', 'ghosted']) {
      const offered = moveChoices(settings, col).map((o) => o.value)
      const dropped = [...offered, col, 'x'].filter((k) => dropDecision(settings, { appId: 'z', column: col }, k).action === 'move')
      expect(dropped.sort()).toEqual([...offered].sort())
    }
  })
})

describe('Closed (owner brief 2026-12-14): computed from the last outcome change, nothing stored', () => {
  const closedIds = (out) => out.closedList.map((x) => x.appId)
  const rejectOn = async (app, date) => client.addEvent(app.id, { type: 'outcome_set', date, data: { outcome: 'rejected' } })

  it('Rejected stays a column for N days from the outcome, then shows as Closed; the other outcomes are Closed at once', async () => {
    const a = await apply(1)
    const b = await apply(2)
    const c = await apply(3)
    await rejectOn(a, '2026-11-02')
    await client.addEvent(b.id, { type: 'outcome_set', date: '2026-11-03', data: { outcome: 'withdrawn' } })
    expect(column(board('2026-11-08'), 'rejected').cards.map((x) => x.appId)).toEqual([a.id])
    expect(closedIds(board('2026-11-08'))).toEqual([b.id])
    const later = board('2026-11-09')
    expect(column(later, 'rejected').cards).toEqual([])
    expect(later.closedList.map((x) => [x.appId, x.outcomeLabel, x.closedDate])).toEqual([[b.id, 'Withdrawn', '2026-11-03'], [a.id, 'Rejected', '2026-11-02']])
    expect(column(later, 'applied').cards.map((x) => x.appId)).toEqual([c.id])
    expect(later.total).toBe(3)
  })

  it('a note, a contact or a view never moves a Closed application back; the clock is the last outcome change, not activity', async () => {
    const a = await apply(1)
    await rejectOn(a, '2026-10-20')
    await client.addEvent(a.id, { type: 'note_added', data: { text: 'later note' } })
    await client.addEvent(a.id, { type: 'contact_added', data: { name: 'Someone' } })
    expect(closedIds(board('2026-11-03'))).toEqual([a.id])
    // Rejected -> Ghosted is a new outcome change, so the days start again
    clock = new Date('2026-11-03T10:00:00.000Z')
    await move(a, 'ghosted')
    expect(column(board('2026-11-03'), 'ghosted').cards.map((x) => x.appId)).toEqual([a.id])
    expect(closedIds(board('2026-11-03'))).toEqual([])
  })

  it('comes back when the outcome becomes active, or when N is raised so that it qualifies again', async () => {
    const a = await apply(1)
    const b = await apply(2)
    await rejectOn(a, '2026-10-20')
    await rejectOn(b, '2026-10-20')
    expect(closedIds(board())).toHaveLength(2)
    await move(a, 'screen')
    expect(column(board(), 'screen').cards.map((x) => x.appId)).toEqual([a.id])
    await store.changeSettings(root, { closedAfterDays: 30 }, { now })
    await client.refreshApplications()
    expect(column(board(), 'rejected').cards.map((x) => x.appId)).toEqual([b.id])
    await store.changeSettings(root, { closedAfterDays: 0 }, { now })
    await client.refreshApplications()
    expect(closedIds(board())).toEqual([b.id])
  })

  it('the setting defaults to 7 when a settings file has none, and the server refuses a bad value', async () => {
    expect(closedAfterDays({})).toBe(7)
    expect(closedAfterDays(defaultSettings())).toBe(7)
    for (const bad of [-1, 1.5, '7', 366, null]) await expect(Promise.resolve().then(() => store.changeSettings(root, { closedAfterDays: bad }, { now }))).rejects.toThrow()
  })

  it('a closed application has no next action, in its first days on the board either', async () => {
    const a = await apply(1)
    await rejectOn(a, '2026-11-03')
    expect(column(board(), 'rejected').cards[0].next).toBeNull()
  })
})

describe('the Move dialog on a card (owner brief 2026-12-14): the same moves as the drag, the same Interview rule', () => {
  const withInterview = () => {
    const settings = defaultSettings()
    settings.stages.work.push({ key: 'interview', label: 'Interview', retired: false })
    return settings
  }
  const round = { name: 'Technical', at: '2026-12-20T14:30' }

  it('lists the stages and the outcomes, never the card\'s own column; a closed card is offered only the other closed column', () => {
    const settings = withInterview()
    const open = moveDialogChoices(settings, { column: 'screen' })
    expect(open.stages.map((o) => o.value)).toEqual(['applied', 'tech', 'onsite', 'offer', 'interview'])
    expect(open.outcomes.map((o) => o.value)).toEqual(['rejected', 'ghosted', 'outcome:offer_accepted', 'outcome:offer_declined', 'outcome:withdrawn', 'outcome:position_closed'])
    // what a drag offers is a subset of what the dialog offers
    for (const o of moveChoices(settings, 'screen')) expect([...open.stages, ...open.outcomes].map((x) => x.value)).toContain(o.value)
    const closed = moveDialogChoices(settings, { column: 'rejected' })
    expect(closed.outcomes.map((o) => o.value)).toEqual(['ghosted'])
    expect(closed.stages.map((o) => o.value)).not.toContain('rejected')
  })

  it('a move into Interview cannot be confirmed without the round name and the date and time; any other choice can', () => {
    const settings = withInterview()
    const card = { column: 'applied' }
    expect(moveDialogReady(settings, card, '', round)).toBe(false)
    expect(moveDialogReady(settings, card, 'interview', null)).toBe(false)
    expect(moveDialogReady(settings, card, 'interview', { name: '  ', at: round.at })).toBe(false)
    expect(moveDialogReady(settings, card, 'interview', { name: 'Technical', at: '' })).toBe(false)
    expect(moveDialogReady(settings, card, 'interview', round)).toBe(true)
    expect(moveDialogReady(settings, card, 'screen', null)).toBe(true)
    expect(moveDialogReady(settings, card, 'outcome:withdrawn', null)).toBe(true)
  })

  it('writes the round with the Interview move, a plain move without one, and an outcome as an outcome_set event', () => {
    const settings = withInterview()
    expect(moveDialogWrite(settings, { column: 'applied' }, 'interview', round)).toEqual({ kind: 'move', body: { toStage: 'interview', interviewName: 'Technical', interviewAt: round.at } })
    expect(moveDialogWrite(settings, { column: 'applied' }, 'screen', round)).toEqual({ kind: 'move', body: { toStage: 'screen' } })
    expect(moveDialogWrite(settings, { column: 'applied' }, 'outcome:position_closed', null)).toEqual({ kind: 'event', event: { type: 'outcome_set', data: { outcome: 'position_closed' } } })
  })

  it('the saved answers of the dialog\'s writes show the follow-up email notice for Rejected, Ghosted and Position closed, not for Withdrawn', async () => {
    const settings = cache().settings
    const write = async (n, choice) => {
      const app = await apply(n)
      const w = moveDialogWrite(settings, { column: 'applied' }, choice, null)
      return followUpNoticeFor([w.kind === 'event' ? await client.addEvent(app.id, w.event) : await client.moveApplication(app.id, w.body)])
    }
    expect(await write(401, 'rejected')).toBe(true)
    expect(await write(402, 'ghosted')).toBe(true)
    expect(await write(403, 'outcome:position_closed')).toBe(true)
    expect(await write(404, 'outcome:withdrawn')).toBe(false)
  })
})
