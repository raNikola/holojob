/**
 * The stage registry of the application tracker (docs/redesign/TRACKER_PLAN.md 1.6, 1.7).
 *
 * Work stages have a key that is created once and never changes, and a label the owner
 * can rename. A stage is retired first; a retired stage may then be deleted for good (owner
 * decision 2026-12-15). Events are append-only and keep only the key, so a deleted stage leaves
 * `{ key, label }` in `stages.deleted`: the history keeps a readable name, and the key is never
 * handed out again. Pure: no I/O, no clock. The store (scripts/application-store.js) reads and
 * writes the settings file and runs the open-application count under its lock.
 */

import {
  CLOSED_COLUMNS,
  DEFAULT_WORK_STAGES,
  FIRST_STAGE,
  INTERVIEW_STAGE,
  MAX_ACTIVE_WORK_STAGES,
  MAX_STAGE_LABEL,
  RESERVED_STAGE_KEYS,
  STAGE_KEY,
  UNFILED,
} from './applicationEnums.js'

export const SETTINGS_VERSION = 1
export const DELETE_HELD_MESSAGE = 'Move the cards to another active column first.'
/**
 * The two whole-number day settings of the tracker (owner decision 2026-12-14), labelled in Settings by what they do. A settings file
 * without a key is valid and reads the default; a key of a removed setting in a file (the old reminder thresholds) is ignored, never
 * validated or rewritten. The other reminder numbers are fixed constants in `reminderConfig.js`. Closed days: how long a Rejected or Ghosted application stays a
 * board column after its last outcome change.
 */
export const DAY_SETTINGS = {
  closedAfterDays: { def: 7, min: 0, max: 365, label: 'Keep Rejected and Ghosted on the board for (days)' },
  reminderGhostDays: { def: 30, min: 1, max: 365, label: 'Suggest marking as ghosted after silence (days)' },
}
export const isDaySetting = (key, value) => Boolean(DAY_SETTINGS[key]) && Number.isInteger(value) && value >= DAY_SETTINGS[key].min && value <= DAY_SETTINGS[key].max
export const daySetting = (settings, key) => (isDaySetting(key, settings?.[key]) ? settings[key] : DAY_SETTINGS[key].def)
export const dayRangeText = (key) => `a whole number ${DAY_SETTINGS[key].min}..${DAY_SETTINGS[key].max}`
export const DEFAULT_CLOSED_AFTER_DAYS = DAY_SETTINGS.closedAfterDays.def
export const MAX_CLOSED_AFTER_DAYS = DAY_SETTINGS.closedAfterDays.max
export const isClosedAfterDays = (value) => isDaySetting('closedAfterDays', value)
export const closedAfterDays = (settings) => daySetting(settings, 'closedAfterDays')
export const MAX_CHANGES = 50

const FIXED_LABELS = {
  [FIRST_STAGE]: 'Applied',
  rejected: 'Rejected',
  ghosted: 'Ghosted',
  [UNFILED]: 'Unfiled',
}

/** A refused registry operation. `status` is the HTTP status the route answers with. */
export class RegistryError extends Error {
  constructor(status, message, extra = {}) {
    super(message)
    this.status = status
    this.extra = extra
  }
}

export function defaultSettings() {
  return {
    version: SETTINGS_VERSION,
    updatedAt: null,
    trackingEnabled: true,
    followUpReminders: true,
    ...Object.fromEntries(Object.entries(DAY_SETTINGS).map(([key, spec]) => [key, spec.def])),
    stages: { work: DEFAULT_WORK_STAGES.map((s) => ({ ...s })) },
    changes: [],
  }
}

/** Returns a message when `settings` is not a well-formed settings object, else null. */
export function settingsProblem(settings) {
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return 'not an object'
  if (settings.version !== SETTINGS_VERSION) return `unknown version ${settings.version}`
  if (typeof settings.trackingEnabled !== 'boolean') return 'trackingEnabled must be true or false'
  if (typeof settings.followUpReminders !== 'boolean') return 'followUpReminders must be true or false'
  // a file written before this setting has none: that is allowed and reads as the default
  for (const key of Object.keys(DAY_SETTINGS)) {
    if (settings[key] !== undefined && !isDaySetting(key, settings[key])) return `${key} must be ${dayRangeText(key)}`
  }
  const work = settings.stages?.work
  if (!Array.isArray(work)) return 'stages.work must be a list'
  // `stages.deleted` is optional: a file written before stages could be deleted has none
  const deleted = settings.stages.deleted
  if (deleted !== undefined) {
    if (!Array.isArray(deleted)) return 'stages.deleted must be a list'
    for (const d of deleted) {
      if (!d || typeof d !== 'object' || typeof d.key !== 'string' || !STAGE_KEY.test(d.key) || typeof d.label !== 'string' || !d.label.trim()) return 'a deleted stage needs a key and a label'
    }
  }
  const keys = new Set()
  for (const stage of work) {
    if (!stage || typeof stage !== 'object') return 'a stage is not an object'
    if (typeof stage.key !== 'string' || !STAGE_KEY.test(stage.key)) return `invalid stage key ${JSON.stringify(stage.key)}`
    if (RESERVED_STAGE_KEYS.includes(stage.key)) return `reserved stage key ${stage.key}`
    if (keys.has(stage.key)) return `duplicate stage key ${stage.key}`
    keys.add(stage.key)
    if (typeof stage.label !== 'string' || !stage.label.trim()) return `stage ${stage.key} has no label`
    // an `interview` flag from an older file is ignored (the Interview stage is fixed by its key), never required
    if (typeof stage.retired !== 'boolean') return `stage ${stage.key} needs retired as true or false`
  }
  if (settings.changes !== undefined && !Array.isArray(settings.changes)) return 'changes must be a list'
  return null
}

export function workStages(settings) {
  return settings.stages.work
}

export function activeStages(settings) {
  return workStages(settings).filter((s) => !s.retired)
}

export function retiredStages(settings) {
  return workStages(settings).filter((s) => s.retired)
}

/** The stages deleted for good, each `{ key, label }` (the label it had when deleted); kept so history stays readable. */
export function deletedStages(settings) {
  return settings.stages?.deleted ?? []
}

/** Whether moving into `key` asks for an interview round: the fixed Interview stage, while it is on the board. */
export const isInterviewStage = (settings, key) => key === INTERVIEW_STAGE && activeStages(settings).some((s) => s.key === key)

/** Keys a stage change may name: `applied` and the active work stages. */
export function selectableStageKeys(settings) {
  return [FIRST_STAGE, ...activeStages(settings).map((s) => s.key)]
}

/** Keys the move route accepts: the selectable stages and the two closed columns. */
export function moveTargets(settings) {
  return [...selectableStageKeys(settings), ...CLOSED_COLUMNS]
}

/** The name shown for a key: fixed, active or retired. An unknown key falls back to itself. */
export function labelFor(key, settings) {
  if (FIXED_LABELS[key]) return FIXED_LABELS[key]
  return workStages(settings).find((s) => s.key === key)?.label ?? deletedStages(settings).find((s) => s.key === key)?.label ?? key
}

/**
 * Where a folded application sits on the board:
 * `null` voided; `rejected` / `ghosted`; `closed` (the Closed panel, grouped by `folded.outcome`);
 * the stage key; or `unfiled` for a retired or unknown stage.
 */
export function boardColumn(folded, settings) {
  if (folded.voided) return null
  if (CLOSED_COLUMNS.includes(folded.outcome)) return folded.outcome
  if (folded.outcome) return 'closed'
  return selectableStageKeys(settings).includes(folded.stage) ? folded.stage : UNFILED
}

// --- operations ------------------------------------------------------------------------------

function cleanLabel(value) {
  const label = typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : ''
  if (!label) throw new RegistryError(400, 'A stage needs a label')
  if (label.length > MAX_STAGE_LABEL) throw new RegistryError(400, `A label is at most ${MAX_STAGE_LABEL} characters`)
  return label
}

const sameLabel = (a, b) => a.toLocaleLowerCase() === b.toLocaleLowerCase()

/** The key a new stage gets: the label slugged with `_`, suffixed `_2`, `_3` ... while taken. */
export function keyForLabel(label, settings) {
  const base = label
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 36)
    .replace(/_+$/g, '') || 'stage'
  // a deleted key is never reused: old events naming it would silently belong to the new column
  const taken = new Set([...RESERVED_STAGE_KEYS, ...workStages(settings).map((s) => s.key), ...deletedStages(settings).map((s) => s.key)])
  let key = base
  for (let n = 2; taken.has(key); n += 1) key = `${base}_${n}`
  return key
}

function requireWorkStage(settings, key) {
  if (RESERVED_STAGE_KEYS.includes(key)) throw new RegistryError(400, `${key} is a fixed stage`)
  const stage = workStages(settings).find((s) => s.key === key)
  if (!stage) throw new RegistryError(404, `Unknown stage ${JSON.stringify(key)}`)
  return stage
}

function requireUniqueLabel(settings, label, exceptKey) {
  const clash = activeStages(settings).find((s) => s.key !== exceptKey && sameLabel(s.label, label))
  if (clash) throw new RegistryError(409, `A stage labelled "${clash.label}" already exists`, { key: clash.key })
}

/**
 * Apply one registry operation to `settings`. Returns { work, change } where `work` is the new
 * ordered list and `change` the entry for the settings log, or `change: null` when nothing changes
 * (a move at an edge). `openCount(key)` is the number of open, non-voided applications whose folded
 * stage is `key`; the caller supplies it under the store lock.
 */
export function applyStageOperation(settings, op, openCount = () => 0) {
  const work = workStages(settings).map((s) => ({ ...s }))
  const next = { ...settings, stages: { ...settings.stages, work } }
  const find = (key) => work.find((s) => s.key === key)

  switch (op.op) {
    case 'add': {
      const label = cleanLabel(op.label)
      const retired = retiredStages(settings).find((s) => sameLabel(s.label, label))
      if (retired) {
        throw new RegistryError(409, `"${retired.label}" is a retired stage; restore it instead`, { retiredKey: retired.key })
      }
      requireUniqueLabel(settings, label)
      if (activeStages(settings).length >= MAX_ACTIVE_WORK_STAGES) {
        throw new RegistryError(400, `At most ${MAX_ACTIVE_WORK_STAGES} work stages`)
      }
      const key = keyForLabel(label, settings)
      work.push({ key, label, retired: false })
      return { settings: next, change: { action: 'add', key, old: null, new: label } }
    }
    case 'rename': {
      const stage = requireWorkStage(settings, op.key)
      if (stage.retired) throw new RegistryError(400, 'Restore a retired stage before renaming it')
      if (op.interview !== undefined) throw new RegistryError(400, 'The interview mark is fixed: only the Interview stage is one')
      if (op.label === undefined) throw new RegistryError(400, 'rename needs a label')
      const label = cleanLabel(op.label)
      requireUniqueLabel(settings, label, stage.key)
      if (label === stage.label) return { settings, change: null }
      find(stage.key).label = label
      return { settings: next, change: { action: 'rename', key: stage.key, old: stage.label, new: label } }
    }
    case 'move': {
      const stage = requireWorkStage(settings, op.key)
      if (stage.retired) throw new RegistryError(400, 'A retired stage has no place on the board')
      if (op.dir !== 'up' && op.dir !== 'down') throw new RegistryError(400, 'dir must be up or down')
      const at = work.findIndex((s) => s.key === stage.key)
      const step = op.dir === 'up' ? -1 : 1
      let other = at + step
      while (work[other]?.retired) other += step
      if (!work[other]) return { settings, change: null }
      ;[work[at], work[other]] = [work[other], work[at]]
      return { settings: next, change: { action: 'move', key: stage.key, old: op.dir === 'up' ? 'down' : 'up', new: op.dir } }
    }
    case 'retire': {
      const stage = requireWorkStage(settings, op.key)
      if (stage.retired) throw new RegistryError(400, 'The stage is already retired')
      if (stage.key === INTERVIEW_STAGE) throw new RegistryError(400, 'The Interview stage is fixed and cannot be retired')
      if (activeStages(settings).length <= 1) throw new RegistryError(400, 'The last work stage cannot be retired')
      const count = openCount(stage.key)
      if (count > 0) {
        throw new RegistryError(409, `Move the ${count} application${count === 1 ? '' : 's'} out first`, { count })
      }
      find(stage.key).retired = true
      return { settings: next, change: { action: 'retire', key: stage.key, old: stage.label, new: null } }
    }
    case 'unretire': {
      const stage = requireWorkStage(settings, op.key)
      if (!stage.retired) throw new RegistryError(400, 'The stage is not retired')
      if (activeStages(settings).length >= MAX_ACTIVE_WORK_STAGES) {
        throw new RegistryError(400, `At most ${MAX_ACTIVE_WORK_STAGES} work stages`)
      }
      requireUniqueLabel(settings, stage.label, stage.key)
      work.splice(work.findIndex((s) => s.key === stage.key), 1)
      work.push({ ...stage, retired: false })
      return { settings: next, change: { action: 'unretire', key: stage.key, old: null, new: stage.label } }
    }
    case 'delete': {
      const stage = requireWorkStage(settings, op.key)
      if (stage.key === INTERVIEW_STAGE) throw new RegistryError(400, 'The Interview stage is fixed and cannot be deleted')
      if (!stage.retired) throw new RegistryError(400, 'Remove the column first; only a removed column can be deleted')
      if (openCount(stage.key) > 0) throw new RegistryError(409, DELETE_HELD_MESSAGE)
      work.splice(work.findIndex((s) => s.key === stage.key), 1)
      next.stages.deleted = [...deletedStages(settings), { key: stage.key, label: stage.label }]
      return { settings: next, change: { action: 'delete', key: stage.key, old: stage.label, new: null } }
    }
    default:
      throw new RegistryError(400, 'op must be add, rename, move, retire, unretire or delete')
  }
}

/**
 * What dropping the work column `fromKey` on the work column `toKey` does in Settings. Pure. The route has
 * only single-step moves, so the result is the ordered list of `move` operations (one per place passed) to
 * send to it; the server stays the authority and may still refuse one. Applied, Rejected, Ghosted and a
 * retired stage are not work columns on the board and are refused as source or target.
 * @returns {{ action: 'move', ops: {op: 'move', key: string, dir: 'up'|'down'}[] }
 *   | { action: 'none', reason: 'busy'|'tracking-off'|'fixed'|'same-position' }}
 */
export function reorderDecision(settings, fromKey, toKey, { busy = false, trackingEnabled = true } = {}) {
  if (!trackingEnabled) return { action: 'none', reason: 'tracking-off' }
  if (busy) return { action: 'none', reason: 'busy' }
  const keys = activeStages(settings).map((s) => s.key)
  const from = keys.indexOf(fromKey)
  const to = keys.indexOf(toKey)
  if (from === -1 || to === -1) return { action: 'none', reason: 'fixed' }
  if (from === to) return { action: 'none', reason: 'same-position' }
  const dir = to < from ? 'up' : 'down'
  return { action: 'move', ops: Array.from({ length: Math.abs(to - from) }, () => ({ op: 'move', key: fromKey, dir })) }
}

/** The settings with `change` logged (last MAX_CHANGES kept) and `updatedAt` bumped. */
export function withChange(settings, change, at) {
  return {
    ...settings,
    updatedAt: at,
    changes: [...(settings.changes ?? []), { at, ...change }].slice(-MAX_CHANGES),
  }
}

/**
 * Merge a backup's settings into the current ones (3.1 step 5): the current switches, labels and
 * order win; a key found only in the backup is appended as retired with its label.
 * Returns { settings, added } with `added` the keys appended.
 */
export function mergeBackupSettings(current, backup, at) {
  const have = new Set([...workStages(current), ...deletedStages(current)].map((s) => s.key))
  // a key the owner deleted here is not brought back as a column; a key the backup deleted is recorded so its history reads
  const added = workStages(backup).filter((s) => !have.has(s.key)).map((s) => s.key)
  const extra = workStages(backup).filter((s) => added.includes(s.key)).map((s) => ({ ...s, retired: true }))
  const taken = new Set([...have, ...added])
  const gone = deletedStages(backup).filter((d) => !taken.has(d.key))
  if (!added.length && !gone.length) return { settings: current, added }
  const stages = { ...current.stages, work: [...workStages(current), ...extra] }
  if (gone.length) stages.deleted = [...deletedStages(current), ...gone.map(({ key, label }) => ({ key, label }))]
  let merged = { ...current, stages }
  for (const stage of extra) merged = withChange(merged, { action: 'restore', key: stage.key, old: null, new: stage.label }, at)
  return { settings: merged, added: [...added, ...gone.map((d) => d.key)] }
}
