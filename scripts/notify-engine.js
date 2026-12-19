/**
 * What is sent, and when it counts as sent. Triggers (notify-service.js) call in here; every send goes through one queue, so two never write the state at once and
 * no caller waits for a message. A delivery that fails is recorded and changes nothing else: not the run, not a schedule, not the comparison set.
 */

import { createHash } from 'node:crypto'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { listMatches } from './job-list.js'
import { loadStore, loadSettings } from './application-store.js'
import { FAILURE_WORDS, sendTelegram } from './notify-telegram.js'
import { readConfig, readState, updateState } from './notify-store.js'
import { dueNow } from '../src/modules/applications/nudges.js'
import { localParts } from '../src/modules/schedule/recurrence.js'
import { TEST_TEXT, followUpText, notificationText, runEventText } from '../src/modules/notifications/model.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const KEPT_DELIVERIES = 20
const KEPT_RUNS = 200
export const RUN_EVENTS_PER_LOOK = 3

/** The same filter gives the same key, whatever order its parts were saved in. */
const canonical = (value) => (Array.isArray(value) ? value.map(canonical) : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map((k) => [k, canonical(value[k])])) : value)
export const filterKey = (query) => createHash('sha256').update(JSON.stringify(canonical(query))).digest('hex').slice(0, 24)

export function createNotifyEngine({
  root = ROOT, matches = (query) => listMatches(query, { root }), send = { telegram: sendTelegram }, config = readConfig, now = Date.now,
  applications = () => ({ store: loadStore(root), settings: loadSettings(root) }), log = () => {},
} = {}) {
  let tail = Promise.resolve()
  /** One after another; a failure of one never stops the next. */
  const queued = (work) => {
    const next = tail.then(work).catch(() => log('a notification could not be worked out'))
    tail = next
    return next
  }

  function record(channel, entry) {
    updateState((state) => {
      state.deliveries[channel] = [{ at: new Date(now()).toISOString(), ...entry }, ...(state.deliveries[channel] ?? [])].slice(0, KEPT_DELIVERIES)
    })
  }

  async function deliver(channel, text, kind, id) {
    const result = await send[channel](text)
    record(channel, { kind, id, outcome: result.ok ? 'sent' : 'failed', reason: result.ok ? null : FAILURE_WORDS[result.reason] ?? FAILURE_WORDS.telegram })
    return result
  }

  async function sendNotification(notification, run) {
    const found = await matches(notification.query)
    for (const channel of notification.channels) {
      if (!found) {
        record(channel, { kind: 'notification', id: notification.id, outcome: 'failed', reason: 'The Jobs list could not be read.' })
        continue
      }
      const key = filterKey(notification.query)
      const setId = `${notification.id}:${channel}`
      const held = readState().sets[setId]
      const before = new Set(held?.filterKey === key ? held.ids : [])
      const newMatches = found.ids.filter((id) => !before.has(id)).length
      if (notification.onlyNew && newMatches === 0) {
        record(channel, { kind: 'notification', id: notification.id, outcome: 'nothing_new', reason: null })
        continue
      }
      const text = notificationText(notification, { newMatches, totalMatches: found.total, waiting: found.waiting }, run)
      const result = await deliver(channel, text, 'notification', notification.id)
      // Only what was delivered is remembered: after a failure the same ads are new again next time.
      if (result.ok) updateState((state) => { state.sets[setId] = { filterKey: key, ids: found.ids } })
    }
  }

  /** The finished runs not announced yet: run events for each (the newest few), then each "when a run finishes" notification once. */
  async function runsFinished(runs) {
    const { notifications, fixed } = config()
    if (fixed.runEvents.enabled) {
      for (const run of runs.slice(-RUN_EVENTS_PER_LOOK)) await deliver('telegram', runEventText(run), 'run_event', null)
    }
    const last = runs.filter((run) => run.status !== 'skipped').at(-1)
    if (!last) return
    for (const n of notifications) if (n.enabled && n.when.type === 'run') await sendNotification(n, last)
  }

  /** Records finished after the first look and not seen before, oldest first. Claimed before anything is sent, so a restart sends nothing twice. */
  function claimRuns(records) {
    const held = readState()
    if (!held.since) {
      updateState((state) => { state.since = new Date(now()).toISOString() }) // the first look: what finished before it is never announced
      return []
    }
    const seen = new Set(held.announced)
    // An interrupted run has no finish time: its start stands in. Times are compared as instants (Python writes +00:00, this process Z).
    const endedAt = (r) => Date.parse(r.finishedAt ?? (r.status === 'interrupted' ? r.startedAt : '') ?? '')
    const fresh = records.filter((r) => r?.runId && r.status !== 'running' && endedAt(r) > Date.parse(held.since) && !seen.has(r.runId))
      .sort((a, b) => endedAt(a) - endedAt(b))
    // Written only when there is something to claim: the look comes twice a minute.
    if (fresh.length) updateState((state) => { state.announced = [...state.announced, ...fresh.map((r) => r.runId)].slice(-KEPT_RUNS) })
    return fresh
  }

  async function followUp() {
    const { fixed } = config()
    if (!fixed.followUpDue.enabled) return
    const at = localParts(fixed.followUpDue.zone, now())
    const { store, settings } = applications()
    const { count } = dueNow(store, settings, `${at.date}T${at.time}`)
    if (count > 0) await deliver('telegram', followUpText(count), 'follow_up', null)
  }

  return {
    lookAtRuns(records) {
      const fresh = claimRuns(records)
      return fresh.length ? queued(() => runsFinished(fresh)) : tail
    },
    timed(id) {
      return queued(async () => {
        const n = config().notifications.find((x) => x.id === id && x.enabled && x.when.type === 'schedule')
        if (n) await sendNotification(n, null)
      })
    },
    followUp: () => queued(followUp),
    /** "Send test": the one send a caller waits for. */
    async test(channel) {
      return deliver(channel, TEST_TEXT, 'test', null)
    },
    idle: () => tail,
  }
}
