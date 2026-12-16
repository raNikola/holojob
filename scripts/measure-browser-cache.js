// What the browser's disposable cache holds at a realistic scale, and whether the localStorage quota is hit or a write fails silently. Synthetic rows only: no file under data/ is read.
// It runs the REAL `saveJobs` (the one writer of the stored list) against a stand-in for localStorage that refuses a write over the quota like a browser does.
//   node scripts/measure-browser-cache.js
import { BROWSER_STORAGE_ALLOWLIST, TOLERATED_UNTIL_MIGRATED } from '../src/modules/browserStorage/allowlist.js'
import { getStorageHealth, STORAGE_QUOTA_CHARS } from '../src/modules/jobs/storageHealth.js'
import { saveJobs } from '../src/modules/jobs/jobStorage.js'

const LOREM = 'Own the product roadmap, work with engineering and design, run discovery with customers, define metrics and report to leadership. '
const row = (i, { text }) => ({
  jobId: `j${String(i).padStart(15, '0')}`, title: `Senior Product Manager ${i % 97}`, company: `Company ${i % 800}`, location: 'Remote, Europe', jobUrl: `https://boards.example.com/company${i % 800}/jobs/${4000000 + i}`,
  provider: 'jobspy', site: 'linkedin', status: 'new', matchScore: 40 + (i % 50), jobopsScore: 30 + (i % 60), firstSeen: '2026-12-01T10:00:00.000Z', datePosted: '2026-12-01T00:00:00.000Z',
  matchedSkills: ['roadmap', 'discovery', 'metrics'], missingSkills: ['sql'], reasons: ['title match', 'seniority match'], redFlags: [], blockedBy: [],
  scoreBreakdown: { title: 20, skills: 18, seniority: 10, location: 8 }, llmFacts: { must: [{ text: 'Product management experience', kind: 'experience' }], nice: [] },
  description: text ? LOREM.repeat(Math.round(text / LOREM.length)) : '',
})

function measure(label, n, textChars) {
  const store = new Map()
  let refused = 0
  const storage = {
    getItem: (k) => store.get(k) ?? null, removeItem: (k) => { store.delete(k) },
    setItem: (k, v) => {
      const others = [...store].filter(([key]) => key !== k).reduce((sum, [key, val]) => sum + key.length + val.length, 0)
      if (others + k.length + v.length > STORAGE_QUOTA_CHARS) { refused += 1; throw new Error('QuotaExceededError') }
      store.set(k, v)
    },
    key: (i) => [...store.keys()][i], get length() { return store.size },
  }
  const jobs = Array.from({ length: n }, (_, i) => row(i, { text: textChars }))
  const result = saveJobs({ meta: null, jobs, filters: {}, importedAt: null }, storage)
  const stored = [...store.values()].reduce((sum, v) => sum + v.length, 0)
  const health = getStorageHealth()
  console.log(`${label.padEnd(46)} rows ${String(n).padStart(6)}  saved ${String(result.saved).padEnd(5)} tier ${String(result.tier).padEnd(8)} stored ${(stored / 1024).toFixed(0).padStart(6)} KB of ${(STORAGE_QUOTA_CHARS / 1024).toFixed(0)} KB  refused writes ${refused}  notice level "${health.level}"${result.saved ? '' : '  (NOT stored; the app says so)'}`)
}

console.log('keys the app may write in a browser (allowlist + tolerated):', [...BROWSER_STORAGE_ALLOWLIST, ...TOLERATED_UNTIL_MIGRATED].map((e) => `${e.key}[${e.store}]`).join(', '))
console.log('the stored job list is ONE key (job-dashboard-discovered-jobs); with the server list on, it holds only the ads the owner worked on, not the 17k active ads.\n')
measure('worked ads only, with text (300 rows, 3 KB text)', 300, 3000)
measure('worked ads only, with text (1500 rows, 3 KB text)', 1500, 3000)
measure('ALL 17,000 active ads, no text (the server-list rows)', 17000, 0)
measure('ALL 17,000 active ads, with 3 KB text each', 17000, 3000)
