// OWNER-RUN, counts only: how unstable is the match key (`jobMatchKey`, the key of job_state and ad_owner_data) on the REAL scored ads?
// Prints numbers and nothing else: no id, title, company, URL or key is ever printed. Read-only: it opens the store and writes nothing.
//   podman run --rm --security-opt label=disable -v /mnt/storage/apps/holojob:/work -w /work -e HOLOJOB_ROOT=/work docker.io/library/node:26-bookworm node scripts/measure-match-key-real.js
// (Node is not on the host. HOLOJOB_ROOT is the folder that holds `data/`. It reads the scored list from the database, so it counts 0 ads until the scored_jobs cutover is done.)
import path from 'node:path'
import { readScoredDocument } from './master-store.js'
import { loadOwnerData } from './ad-owner-store.js'
import { jobMatchKey } from '../src/modules/jobs/jobStorage.js'
import { identityJobUrl } from '../src/modules/jobs/manualJob.js'

const root = path.resolve(process.env.HOLOJOB_ROOT || path.join(path.dirname(new URL(import.meta.url).pathname), '..'))
const doc = readScoredDocument(root)
const ads = doc?.jobs ?? []
const tcl = (a) => `${a.title}|${a.company}|${a.location}`.toLowerCase().replace(/\s+/g, ' ').trim()
const identityKey = (a) => { const id = identityJobUrl(a.jobUrl); return id ? `url:${id.toLowerCase()}` : jobMatchKey(a) }
const group = (list, keyOf) => { const m = new Map(); for (const a of list) { const k = keyOf(a); m.set(k, (m.get(k) ?? 0) + 1) } return m }

const keys = group(ads, jobMatchKey)
const identity = group(ads, identityKey)
const withUrl = ads.filter((a) => String(a.jobUrl ?? '').trim()).length
const sameAdOtherUrl = new Map()
for (const a of ads) {
  if (!String(a.jobUrl ?? '').trim()) continue
  const set = sameAdOtherUrl.get(tcl(a)) ?? new Set()
  set.add(jobMatchKey(a))
  sameAdOtherUrl.set(tcl(a), set)
}
const reposted = [...sameAdOtherUrl.values()].filter((s) => s.size > 1)
const liveKeys = new Set(ads.map(jobMatchKey))
let orphaned = null
let ownerRows = null
try {
  const rows = Object.keys(loadOwnerData(root).rows ?? {})
  ownerRows = rows.length
  orphaned = rows.filter((k) => !liveKeys.has(k)).length
} catch { /* the owner store is not on: nothing to compare */ }

console.log(`scored ads read: ${ads.length}`)
console.log(`  with a URL: ${withUrl}; without (key is title|company|location): ${ads.length - withUrl}`)
console.log(`  distinct match keys: ${keys.size}; ads sharing a key with another ad: ${[...keys.values()].filter((n) => n > 1).reduce((s, n) => s + n, 0)}`)
console.log(`  keys that would merge under the identity-URL form (same ad, tracking parameters or fragment only): ${keys.size - identity.size}`)
console.log(`  same title+company+location under more than one URL key (a reposted or moved ad): ${reposted.length} groups, ${reposted.reduce((s, x) => s + x.size, 0)} keys`)
console.log(ownerRows === null ? '  owner data store: not on, nothing compared' : `  owner-data keys: ${ownerRows}; of them with no scored ad now (the ad is gone or its key changed): ${orphaned}`)
