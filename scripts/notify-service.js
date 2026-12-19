/**
 * The two triggers of notifications in this server process, started once by local-server.js: the run records (a finished run) and the scheduler's clock
 * (schedule-runner.js, the same recurrence rules) for the timed ones. Nothing here is awaited by a run or a schedule.
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { demoModeOn } from './candidate-store.js'
import { createNotifyEngine } from './notify-engine.js'
import { readConfig, readState, updateState } from './notify-store.js'
import { createScheduleRunner } from './schedule-runner.js'
import { asSchedule, followUpWhen } from '../src/modules/notifications/model.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const RECORD_NAME = /^\d{8}T\d{6}Z-[0-9A-Za-z]{1,32}\.json$/
const SCAN = 100 // the newest records looked at: a run's record is named by its start, and skipped occurrences come in between
export const LOOK_EVERY_MS = 30_000
export const FOLLOW_UP_ID = 'follow-up-due'

export function recentRuns(dir = path.join(process.env.HOLOJOB_ANALYTICS_DIR || path.join(ROOT, 'data/analytics'), 'runs')) {
  let names
  try {
    names = fs.readdirSync(dir).filter((n) => RECORD_NAME.test(n)).sort().slice(-SCAN)
  } catch {
    return []
  }
  return names.flatMap((name) => {
    try {
      return [JSON.parse(fs.readFileSync(path.join(dir, name), 'utf-8'))]
    } catch {
      return []
    }
  })
}

/** The timed notifications as the clock reads them, and the follow-up message's daily time. */
export function timedSchedules({ notifications, fixed } = readConfig()) {
  const timed = notifications.filter((n) => n.when.type === 'schedule').map((n) => asSchedule(n.when, { id: n.id, enabled: n.enabled }))
  return [...timed, asSchedule(followUpWhen(fixed.followUpDue), { id: FOLLOW_UP_ID, enabled: fixed.followUpDue.enabled })]
}

export function createNotifyService({ engine = createNotifyEngine({ log: (m) => console.log(`[notify] ${m}`) }), records = recentRuns, everyMs = LOOK_EVERY_MS } = {}) {
  const runner = createScheduleRunner({
    readSchedules: timedSchedules,
    readState: () => ({ schedules: readState().timers }),
    writeStateEntry: (id, entry) => updateState((state) => {
      if (entry === null) delete state.timers[id]
      else state.timers[id] = entry
    }),
    startOccurrence: async (schedule) => {
      // Handed to the engine's queue and not waited for: a slow delivery must not hold the clock.
      if (schedule.id === FOLLOW_UP_ID) engine.followUp()
      else engine.timed(schedule.id)
      return { outcome: 'started' }
    },
    oneAtATime: false,
    log: (message) => console.log(`[notify] ${message}`),
  })
  let poll = null
  const look = () => {
    try {
      engine.lookAtRuns(records())
    } catch {
      console.log('[notify] the run history could not be read')
    }
  }
  return {
    engine,
    start() {
      if (demoModeOn()) return // the demo sends nothing
      runner.start()
      look()
      poll = setInterval(look, everyMs)
      poll.unref?.()
    },
    stop() {
      clearInterval(poll)
      runner.stop()
    },
    reload: () => runner.reload(),
  }
}

export const notifyService = createNotifyService()
