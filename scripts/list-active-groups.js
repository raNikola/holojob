#!/usr/bin/env node
/**
 * The Active list of the Jobs screen as the server builds it (`queryJobList`, default filters), read only, one pair per ad: [jobId, group].
 * The group is `listGroupOf` of the row (strong, possible, weak, notRead, blocked, closed, unscored), so the tier code is the screen's own.
 * Output: JSON on stdout, ids and group names only. Used by `scripts/measure_list_tiers.py`.
 *
 *   scripts/node-sandbox node scripts/list-active-groups.js [--root DIR] [--detail]
 *
 * `--root DIR` is the folder that holds `data/` (default: $HOLOJOB_ROOT, else /mnt/storage/apps/holojob; Re-scrape passes its own root).
 * `--detail` writes one object per ad instead of a pair, with the marks the paid backlog pass (`run_budget.backlog_candidates`) needs and nothing else:
 * { id, group, historyState, protectedAd, worked, manualEntry, filtered, closed, ownerProtected, windowExcluded }. `windowExcluded` is the reason code of the Recommended window's own exclusion
 * (`windowExclusionOf`: rejected, closed, expired) or null: reading and matching leave such an ad out and never count it (owner decision 2026-12-14). `worked` is the owner's work on the ad (any status but new, Keep,
 * an application, notes, assets), as `hasUserData` and the application overlay already say it. No text, title or company is written.
 * `--protected` writes instead every Applied, Saved or Keep ad, History included, as { id, title, company, closed }: the end-of-run check of Re-scrape
 * (`protected_audit.py`) names the ads it lists on the Activity screen. It stays on the server.
 */
import { readJobsFile } from './master-store.js'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { loadSettings as loadApplicationSettings, loadStore } from './application-store.js'
import { loadState } from './job-state-store.js'
import { readMutedKeys } from './company-mutes.js'
import { appliedJobIds } from '../src/modules/applications/appliedFilter.js'
import { hasUserData, importJobsFromFile, jobMatchKey } from '../src/modules/jobs/jobStorage.js'
import { queryJobList } from '../src/modules/jobs/jobListQuery.js'
import { listGroupOf } from '../src/modules/jobs/fitTier.js'
import { isClosedAd } from '../src/modules/jobs/jobHistory.js'
import { windowExclusionOf } from '../src/modules/jobs/recommendedWindow.js'

const argv = process.argv.slice(2)
const rootAt = argv.indexOf('--root')
const DATA_ROOT = rootAt >= 0 && argv[rootAt + 1] ? argv[rootAt + 1] : (process.env.HOLOJOB_ROOT || '/mnt/storage/apps/holojob')
const DETAIL = argv.includes('--detail')
const PROTECTED_ONLY = argv.includes('--protected')
const readDoc = (rel) => readJobsFile(`${DATA_ROOT}/${rel}`) // the scored list from the database when that store is master

const run = spawnSync('python3', ['python/job_discovery/all_ads.py', '--root', DATA_ROOT], { encoding: 'utf-8', maxBuffer: 512 * 1024 * 1024 })
const answer = run.status === 0 ? JSON.parse(run.stdout) : null
if (!(answer?.ok === true && Array.isArray(answer.rows))) { console.error('all_ads.py gave no rows'); process.exit(1) }
const scored = readDoc('data/jobs/scored_jobs.json')
const stateDoc = loadState(DATA_ROOT).doc
const store = loadStore(DATA_ROOT)
const result = queryJobList({
  stored: importJobsFromFile({ meta: scored.meta, jobs: scored.jobs }, null).jobs,
  server: answer.rows,
  jobStateDoc: stateDoc,
  mutedKeys: readMutedKeys(DATA_ROOT), // a muted company's unprotected ads are not in Active, so the backlog and the reading walk never offer them
  applications: { status: 'ready', store, settings: loadApplicationSettings(DATA_ROOT) },
  reference: Date.now(), mode: PROTECTED_ONLY ? 'all' : 'active', filters: {}, classes: [], recent: false, sort: null, offset: 0, limit: 100000, withIds: true, withCounts: false, withApplied: !PROTECTED_ONLY, // the paid steps still read Applied ads in the list they are given (they go first); the screen's Active no longer shows them
  activeWindowDays: (fs.existsSync(`${DATA_ROOT}/data/ai/settings.json`) ? readDoc('data/ai/settings.json').activeWindowDays : null) ?? 14, // the default of ai_gate.DEFAULT_SETTINGS when Settings holds none
})
// Applied, Saved or Keep (owner decision 2026-12-05): these go first in the paid steps. Rejected is not one of them.
const appliedIds = appliedJobIds(store) // non-voided applications only: a voided one protects nothing (owner decision 2026-12-11)
// One truth (owner decision 2026-12-16): `protectedAd` is the list's own mark, worked out by composeJobList from the server's statuses and Keep, the application store and, only for an
// ad the store knows nothing about, the legacy mark. This script keeps no second rule of its own, except the Rejected exception below.
const ownerProtected = (row) => {
  if (appliedIds.has(row.jobId)) return true
  // Rejected wins over Keep and Saved for the window and the walk (owner decision 2026-12-14): a Dismissed ad takes no paid step; Undo brings it back.
  if ((stateDoc?.jobs?.[jobMatchKey(row)]?.status ?? row.status) === 'rejected') return false
  return row.protectedAd === true
}
const detail = (row) => ({
  id: row.jobId,
  group: listGroupOf(row),
  historyState: row.historyState ?? null,
  protectedAd: row.protectedAd === true,
  worked: hasUserData(row) || row.protectedAd === true || row.keptByUser === true || Boolean(row.applicationTracking) || (Boolean(row.status) && row.status !== 'new'),
  manualEntry: row.manualEntry === true,
  filtered: row.serverOnly === true && row.from === 'filtered',
  closed: isClosedAd(row),
  ownerProtected: ownerProtected(row),
  windowExcluded: ownerProtected(row) ? null : windowExclusionOf(row),
  applied: appliedIds.has(row.jobId), // the expiry check asks after Saved and Keep ads, not Applied ones
})
const out = PROTECTED_ONLY
  ? result.rows.filter(ownerProtected).map((row) => ({ id: row.jobId, title: row.title ?? '', company: row.company ?? '', closed: isClosedAd(row) }))
  : result.rows.map((row) => (DETAIL ? detail(row) : [row.jobId, listGroupOf(row)]))
console.log(JSON.stringify(out))
