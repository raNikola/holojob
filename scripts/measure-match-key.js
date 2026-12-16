// How often does the match key (`jobMatchKey`, the key of job_state and ad_owner_data) change for the SAME ad? Synthetic ads only: no file under data/ is read.
// For each kind of change it prints how many of N ads get another key, and how many would keep theirs under the identity form of the URL (`identityJobUrl`, for
// comparison only; nothing here changes a key). Decides whether ad_owner_data needs a stable id later.
//   node scripts/measure-match-key.js [N]
import { jobMatchKey } from '../src/modules/jobs/jobStorage.js'
import { identityJobUrl } from '../src/modules/jobs/manualJob.js'

const N = Number(process.argv[2]) || 2000
const BOARDS = [
  (i) => `https://boards.greenhouse.io/acme${i % 40}/jobs/${4000000 + i}`,
  (i) => `https://jobs.lever.co/acme${i % 40}/${'abcdef12-0000-4000-8000-'}${String(i).padStart(12, '0')}`,
  (i) => `https://www.linkedin.com/jobs/view/${3700000000 + i}`,
  (i) => `https://jobs.workable.com/view/Xk${i}/senior-product-manager-in-nis`,
  (i) => `https://jobs.ashbyhq.com/acme${i % 40}/${'1111aaaa-0000-4000-8000-'}${String(i).padStart(12, '0')}`,
  (i) => `https://careers.example${i % 40}.com/openings?gh_jid=${5000000 + i}`,
]
const ads = Array.from({ length: N }, (_, i) => ({ jobId: `j${i}`, title: `Senior Product Manager ${i % 7}`, company: `Acme ${i % 40}`, location: 'Niš', jobUrl: BOARDS[i % BOARDS.length](i) }))

const upperHost = (u) => u.replace(/^(https?:\/\/)([^/]+)/i, (_m, p, h) => p + h.toUpperCase())
const upperPath = (u) => u.replace(/^(https?:\/\/[^/]+)(.*)$/i, (_m, h, rest) => h + rest.toUpperCase())
const CHANGES = {
  'host in capitals': (a) => ({ ...a, jobUrl: upperHost(a.jobUrl) }),
  'path in capitals': (a) => ({ ...a, jobUrl: upperPath(a.jobUrl) }),
  'spaces around the URL': (a) => ({ ...a, jobUrl: `  ${a.jobUrl}\n` }),
  'tracking parameters added (utm_*)': (a) => ({ ...a, jobUrl: `${a.jobUrl}${a.jobUrl.includes('?') ? '&' : '?'}utm_source=x&utm_medium=y` }),
  'tracking parameters added (ref, fbclid)': (a) => ({ ...a, jobUrl: `${a.jobUrl}${a.jobUrl.includes('?') ? '&' : '?'}ref=feed&fbclid=abc` }),
  'trailing slash': (a) => ({ ...a, jobUrl: `${a.jobUrl}/` }),
  'fragment (#apply)': (a) => ({ ...a, jobUrl: `${a.jobUrl}#apply` }),
  'http instead of https': (a) => ({ ...a, jobUrl: a.jobUrl.replace('https://', 'http://') }),
  'www added or removed': (a) => ({ ...a, jobUrl: a.jobUrl.includes('://www.') ? a.jobUrl.replace('://www.', '://') : a.jobUrl.replace('://', '://www.') }),
  'a changed URL (the board moved the ad: new slug or host, same ad)': (a) => ({ ...a, jobUrl: a.jobUrl.replace(/\/(\d{4,})/, '/v2/$1').replace('jobs.', 'job-boards.') }),
  'no URL, title changed ("Senior" dropped)': (a) => ({ ...a, jobUrl: '', title: a.title.replace('Senior ', '') }),
  'no URL, location written another way': (a) => ({ ...a, jobUrl: '', location: 'Nis, Serbia' }),
}
const withoutUrl = (a) => ({ ...a, jobUrl: '' })
const identityKey = (a) => { const id = identityJobUrl(a.jobUrl); return id ? `url:${id.toLowerCase()}` : jobMatchKey(a) }

console.log(`synthetic ads: ${N} (${BOARDS.length} board shapes)`)
console.log('change'.padEnd(66), 'key changes'.padStart(12), 'identity-URL form keeps it'.padStart(28))
for (const [name, change] of Object.entries(CHANGES)) {
  const noUrl = name.startsWith('no URL')
  const base = noUrl ? ads.map(withoutUrl) : ads
  const changed = base.filter((a) => jobMatchKey(change(a)) !== jobMatchKey(a)).length
  const kept = base.filter((a) => jobMatchKey(change(a)) !== jobMatchKey(a) && identityKey(change(a)) === identityKey(a)).length
  console.log(name.padEnd(66), `${changed} / ${N}`.padStart(12), (noUrl ? 'n/a (no URL)' : `${kept} / ${changed}`).padStart(28))
}
