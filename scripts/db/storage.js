// Which store is master, and the master database (SQLITE_MIGRATION_PLAN section 7, step 4c). Twin of python/storage/storage_config.py.
// `<data>/config/storage.json` = { "job_state": "json" | "sqlite", "ai_ledger": ... }. Missing file or key = "json": nothing moves until the owner's
// cutover command writes the flag. An unreadable file or an unknown value THROWS (never a silent fall back to json: that would split the truth).
import fs from 'node:fs'
import path from 'node:path'
import { replaceFileAtomic } from '../atomic-file.js'
import { connect } from './connect.js'
import { loadMigrations, pendingVersions } from './migrate.js'

const MASTER_ONLY_STORES = ['job_state', 'ai_ledger', 'paid_fit3', 'paid_jobops', 'paid_qualification', 'applications', 'application_settings', 'ad_owner_data', 'candidate_data', 'ai_memory'] // ai_memory: json = the browser holds AI Memory, sqlite = the server does; json or sqlite (ad_owner_data: TD-02, no JSON file: json = the browser holds the owner's per-ad data, sqlite = the server does) (the last three: the paid-answer caches, stage 5)
const MASTER_SHADOW_STORES = ['filtered_ads', 'job_history', 'scored_jobs', 'manual_jobs'] // json, shadow (the database follows the JSON) or sqlite (master)
const SHADOW_ONLY_STORES = ['discovered_jobs', 'runs'] // json or shadow only: the derived view and the run records stay files
export const MASTER_STORES = [...MASTER_ONLY_STORES, ...MASTER_SHADOW_STORES] // may be 'sqlite' (the database is master)
export const SHADOW_STORES = [...MASTER_SHADOW_STORES, ...SHADOW_ONLY_STORES] // may be 'shadow'
export const STORES = [...MASTER_ONLY_STORES, ...MASTER_SHADOW_STORES, ...SHADOW_ONLY_STORES]
const allowed = (store) => ['json', 'shadow', 'sqlite'].filter((b) => (b !== 'sqlite' || MASTER_STORES.includes(store)) && (b !== 'shadow' || SHADOW_STORES.includes(store)))

export class StorageConfigError extends Error {
  constructor(message) {
    super(message)
    this.name = 'StorageConfigError'
  }
}

export class StorageNotReady extends Error {
  constructor(message) {
    super(message)
    this.name = 'StorageNotReady'
  }
}

export const configPath = (dataDir) => path.join(dataDir, 'config', 'storage.json')
export const databasePath = (dataDir) => path.join(dataDir, 'db', 'holojob.db')
/** Is `folder` a data folder, as opposed to a scratch copy with the same sub-folder names? For the readers that are handed a file path. */
export const isDataDir = (folder) => path.basename(folder) === 'data' || folder === process.env.HOLOJOB_DATA_DIR || fs.existsSync(configPath(folder)) || fs.existsSync(databasePath(folder))

export function readConfig(dataDir) {
  let text
  try {
    text = fs.readFileSync(configPath(dataDir), 'utf-8')
  } catch (err) {
    if (err.code === 'ENOENT') return {}
    throw new StorageConfigError('storage.json is unreadable; refusing to guess which store is master')
  }
  let doc
  try {
    doc = JSON.parse(text)
  } catch {
    throw new StorageConfigError('storage.json is unreadable; refusing to guess which store is master')
  }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw new StorageConfigError('storage.json is not an object')
  for (const [key, value] of Object.entries(doc)) {
    if (!STORES.includes(key) || !allowed(key).includes(value)) throw new StorageConfigError(`storage.json has an unknown store or backend: ${key}`)
  }
  return doc
}

export function storageBackend(dataDir, store) {
  if (!STORES.includes(store)) throw new Error(`unknown store: ${store}`)
  return readConfig(dataDir)[store] ?? 'json'
}

/** The Node server's connection waits this long for a lock, then the caller pauses asynchronously and tries again (job-state-store.js `writeWhenFree`): a sync wait parks the whole event loop. Python keeps the 30 s default. */
export const NODE_BUSY_TIMEOUT_MS = 100

const open = new Map()

// Stage 7 (docs/plans/sqlite-stage7.md): these stores have no JSON read or write path left. Twin of python/storage/storage_config.py RETIRED.
export const RETIRED = { job_state: 'jobs/job-state.json', ai_ledger: 'ai/usage-ledger.jsonl', application_settings: 'applications/settings.json', applications: 'applications/applications.json', paid_fit3: 'cache/fit3.json', paid_jobops: 'cache/jobops-fit.json', paid_qualification: 'cache/qualification.json', manual_jobs: 'jobs/manual_jobs.json', scored_jobs: 'jobs/scored_jobs.json', filtered_ads: 'jobs/filtered_ads.json', job_history: 'jobs/job_history.json' }

/** The flag says sqlite, or the store is retired and has no JSON file to move (a fresh instance). */
export const isMasterStore = (dataDir, store) => storageBackend(dataDir, store) === 'sqlite' || (store in RETIRED && !fs.existsSync(path.join(dataDir, RETIRED[store])))

/** A fresh instance that has written nothing: a read finds the store empty without creating the database. */
export const storeUnwritten = (dataDir, store) => storageBackend(dataDir, store) !== 'sqlite' && isMasterStore(dataDir, store) && !fs.existsSync(databasePath(dataDir))

const notCutOver = (store) => `${store} is still in its JSON file (${RETIRED[store]}): stop the server and run scripts/store_cutover.py cutover ${store} --confirm`

/** Is the database this store's home? A retired store has no other home, so this is true or a refusal (never false: that would mean reading the frozen file). */
export function holdsStore(dataDir, store) {
  if (!(store in RETIRED)) return storageBackend(dataDir, store) === 'sqlite'
  if (!isMasterStore(dataDir, store)) throw new StorageNotReady(notCutOver(store))
  return true
}

export const openDb = (dataDir, store) => (store in RETIRED ? openMasterDb(dataDir, store) : openStoreDb(dataDir))

let nothing = null
/** For a read: a fresh instance that has written nothing answers from an empty in-memory database, so a read creates no file. */
export function openReadDb(dataDir, store) {
  if (store in RETIRED && storeUnwritten(dataDir, store)) return (nothing ??= connect(':memory:'))
  return openDb(dataDir, store)
}

// Stage 7: the owner's per-ad data and the profile with the intelligence are the server's from the start. They have no `json` mode outside DEMO_MODE (the demo keeps
// everything in the page). One exception: profile or intelligence files without the flag are an install that was never cut over, which is refused until
// scripts/candidate_cutover.py copies them in (a write would otherwise replace them). Twin of python/storage/storage_config.py.
const CANDIDATE_FILES = ['profile/candidate-profile.json', 'intelligence/candidate-intelligence.json']
const demo = () => ['1', 'true'].includes((process.env.DEMO_MODE ?? '').toLowerCase())

export function serverStoreOn(dataDir, store) {
  if (storageBackend(dataDir, store) === 'sqlite') return true
  if (demo()) return false
  return store === 'ad_owner_data' || !CANDIDATE_FILES.some((file) => fs.existsSync(path.join(dataDir, file)))
}

export function openServerStore(dataDir, store) {
  if (!serverStoreOn(dataDir, store)) throw new StorageNotReady(`${store} is not served by the database here`)
  if (storageBackend(dataDir, store) !== 'sqlite' && !fs.existsSync(databasePath(dataDir))) connect(databasePath(dataDir)).close()
  return openStoreDb(dataDir)
}

/** For a read: a fresh instance that has written nothing answers from an empty in-memory database, so a read creates no file. */
export function openServerStoreRead(dataDir, store) {
  if (serverStoreOn(dataDir, store) && storageBackend(dataDir, store) !== 'sqlite' && !fs.existsSync(databasePath(dataDir))) return (nothing ??= connect(':memory:'))
  return openServerStore(dataDir, store)
}

/** Before a fresh instance's first write: record that the database is this store's home (the profile's projection file must not read as "never cut over" afterwards). */
export function claimServerStore(dataDir, store) {
  if (storageBackend(dataDir, store) === 'sqlite') return
  fs.mkdirSync(path.dirname(configPath(dataDir)), { recursive: true, mode: 0o700 })
  replaceFileAtomic(configPath(dataDir), `${JSON.stringify({ ...readConfig(dataDir), [store]: 'sqlite' }, null, 2)}\n`, { mode: 0o600 })
}

/** The database for a retired store. A JSON file that was never cut over is refused; a fresh instance gets its database here. */
export function openMasterDb(dataDir, store) {
  if (!isMasterStore(dataDir, store)) throw new StorageNotReady(notCutOver(store))
  if (storageBackend(dataDir, store) !== 'sqlite' && !fs.existsSync(databasePath(dataDir))) connect(databasePath(dataDir)).close()
  return openStoreDb(dataDir)
}

/** The master database, opened once per data folder. It must exist and be current: Node never migrates (single migration owner). */
export function openStoreDb(dataDir) {
  const file = databasePath(dataDir)
  const cached = open.get(file)
  if (cached) return cached
  if (!fs.existsSync(file)) throw new StorageNotReady('storage.json says sqlite but data/db/holojob.db does not exist')
  const db = connect(file, { migrate: false, busyTimeoutMs: NODE_BUSY_TIMEOUT_MS })
  try {
    if (pendingVersions(db, loadMigrations()).length > 0) throw new StorageNotReady('the database schema is older than this code: run scripts/migrate_sqlite.py')
  } catch (err) {
    db.close()
    throw err
  }
  open.set(file, db)
  return db
}

/** For tests and shutdown. */
export function closeStoreDbs() {
  for (const db of open.values()) db.close()
  open.clear()
}

export { copyDatabase, setCopiedGeneration } from './driver.js' // for scripts/check-view-recovery.js
