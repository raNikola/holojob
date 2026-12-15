/**
 * The scheduler of this server process: the clock (schedule-runner.js) wired to the stores and to the real start functions. Started once by local-server.js,
 * never by the Vite dev middleware or by importing this file.
 */

import { createScheduleRunner } from './schedule-runner.js'
import { readSchedules, readState, writeStateEntry } from './schedule-store.js'
import { createStarter } from './schedule-start.js'

export const scheduleService = createScheduleRunner({
  readSchedules,
  readState,
  writeStateEntry,
  startOccurrence: createStarter(),
  log: (message) => console.log(`[schedule] ${message}`), // ids and times only
})
