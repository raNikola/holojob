/**
 * Retention of the backups made on the owner's request (docs/plans/retention.md): the newest N of each kind are kept, the rest is listed, and removed only
 * when the owner confirms that list. Automatic versions (data/backups/auto), database snapshots and any name not below are never listed.
 * Answers carry names, counts and sizes only.
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { PRIVATE_DIR_MODE, PRIVATE_FILE_MODE, replaceFileAtomic } from './atomic-file.js'

export const DEFAULT_KEEP = 5
export const MAX_KEEP = 100
const TIME = '\\d{8}[-T]?\\d{6}(\\d+)?Z?(-\\d+)?'
export const KINDS = [
  { id: 'applications', label: 'Application tracker copies', dir: 'data/backups', prefix: 'applications-' },
  { id: 'browser-state', label: 'Browser state exports', dir: 'data/backups', prefix: 'browser-state-', suffix: '.json' },
  { id: 'profile-import', label: 'Profile before an import', dir: 'data/backups', prefix: 'profile-import-' },
  { id: 'competency', label: 'Competency backups', dir: 'data/backups', prefix: 'competency-2c3-' },
  { id: 'older-key', label: 'Ledger before an older-key prune', dir: 'data/backups', prefix: 'older-key-' },
  { id: 'infostud-description', label: 'Ledger before an Infostud repair', dir: 'data/backups', prefix: 'infostud-description-' },
  { id: 'profile-reset', label: 'Profile before a reset', dir: 'data', prefix: 'profile.bak-' },
]

export class RetentionError extends Error {
  constructor(status, code, message) {
    super(message)
    this.status = status
    this.code = code
  }
}

const settingsFile = (root) => path.join(root, 'data/config/backup-retention.json')
const validKeep = (n) => Number.isInteger(n) && n >= 1 && n <= MAX_KEEP

export function readKeep(root) {
  try {
    const keep = JSON.parse(fs.readFileSync(settingsFile(root), 'utf-8')).keep
    return validKeep(keep) ? keep : DEFAULT_KEEP
  } catch {
    return DEFAULT_KEEP
  }
}

export function writeKeep(root, keep) {
  if (!validKeep(keep)) throw new RetentionError(400, 'bad_keep', `Keep a whole number from 1 to ${MAX_KEEP}.`)
  fs.mkdirSync(path.dirname(settingsFile(root)), { recursive: true, mode: PRIVATE_DIR_MODE })
  replaceFileAtomic(settingsFile(root), `${JSON.stringify({ keep }, null, 2)}\n`, { mode: PRIVATE_FILE_MODE })
  return keep
}

/** Bytes of a file, or of every file under a folder; a symlink counts as itself and is not followed. */
function sizeOf(abs) {
  const stat = fs.lstatSync(abs)
  if (!stat.isDirectory()) return stat.size
  return fs.readdirSync(abs).reduce((sum, name) => sum + sizeOf(path.join(abs, name)), 0)
}

function entriesOf(root, kind) {
  const pattern = new RegExp(`^${kind.prefix.replace(/[.]/g, '\\.')}${TIME}${(kind.suffix ?? '').replace('.', '\\.')}$`)
  let found
  try {
    found = fs.readdirSync(path.join(root, kind.dir), { withFileTypes: true })
  } catch {
    return []
  }
  return found
    .filter((e) => !e.isSymbolicLink() && (kind.suffix ? e.isFile() : e.isDirectory()) && pattern.test(e.name))
    .map((e) => e.name)
    .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))
}

/** What exists and what a confirm would remove. `previewSha` names exactly that list. */
export function retentionPlan(root) {
  const keep = readKeep(root)
  const kinds = KINDS.map((kind) => {
    const names = entriesOf(root, kind)
    const remove = names.slice(keep).map((name) => ({ path: `${kind.dir}/${name}`, bytes: sizeOf(path.join(root, kind.dir, name)) }))
    return { id: kind.id, label: kind.label, total: names.length, remove }
  }).filter((k) => k.total > 0)
  const remove = kinds.flatMap((k) => k.remove)
  return {
    keep,
    kinds,
    removeCount: remove.length,
    removeBytes: remove.reduce((sum, r) => sum + r.bytes, 0),
    previewSha: crypto.createHash('sha256').update(JSON.stringify(remove)).digest('hex'),
  }
}

export function applyRetention(root, { confirm, previewSha } = {}) {
  if (confirm !== true) throw new RetentionError(400, 'confirm_required', 'Confirm the list first.')
  const plan = retentionPlan(root)
  if (previewSha !== plan.previewSha) throw new RetentionError(409, 'stale', 'The list has changed since it was shown. Nothing was removed; check it again.')
  const removed = []
  for (const item of plan.kinds.flatMap((k) => k.remove)) {
    fs.rmSync(path.join(root, item.path), { recursive: true, force: true })
    removed.push(item.path)
  }
  return { removed, plan: retentionPlan(root) }
}
