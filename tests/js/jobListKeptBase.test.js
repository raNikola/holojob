// Stage 4b: the part of the Jobs list that does not depend on the owner's filters is kept between clicks, and Search reads only "which ads hold a term". Neither may change an
// answer: the kept path must equal the unkept one, and the list built from rows without text plus the matched terms must equal the list built from the full text.
import { describe, expect, it } from 'vitest'
import { clearListBases, listBaseCache, queryJobList } from '../../src/modules/jobs/jobListQuery.js'

const NOW = Date.parse('2026-11-20T12:00:00Z')
const TEXTS = ['Own the payments roadmap', 'Kubernetes and discovery', 'plain text', 'Remote-first. Roadmap and stakeholders', 'İstanbul office', 'roadmap kubernetes']
const rows = Array.from({ length: 24 }, (_, i) => ({
  jobId: `j${i}`, title: i % 3 ? 'Product Manager' : 'Delivery Lead', company: ['Acme', 'Globex'][i % 2], location: i % 4 ? 'Remote' : 'Berlin', site: 'linkedin', provider: 'jobspy',
  jobUrl: `https://x.example/${i}`, description: TEXTS[i % TEXTS.length], matchScore: 40 + i, jobopsScore: 30 + 2 * i, blockedBy: [], dataStatus: 'ok', firstSeen: new Date(NOW - 3 * 864e5).toISOString(),
  datePosted: new Date(NOW - i * 864e5).toISOString(), _clearRemote: null,
}))
const withoutText = rows.map(({ description, ...rest }) => rest)
const matchedTerms = (terms) => {
  const out = new Map()
  for (const row of rows) {
    const found = terms.filter((term) => String(row.description).toLowerCase().includes(term))
    if (found.length) out.set(row.jobId, found.join(' '))
  }
  return out
}
const ask = (stored, extra) => queryJobList({ stored, server: null, applications: null, jobStateDoc: null, reference: NOW, activeWindowDays: 14, minFitScore: 50, offset: 0, limit: 10, ...extra })
const same = (a, b) => { expect(b.rows.map((r) => r.jobId)).toEqual(a.rows.map((r) => r.jobId)); expect(b.total).toBe(a.total); expect(b.counts).toEqual(a.counts); expect(b.fitView).toEqual(a.fitView) }

describe('the kept part of the list', () => {
  const queries = [
    { mode: 'active', filters: {} }, { mode: 'active', filters: { fitView: 'all' } }, { mode: 'active', filters: { remoteOnly: true, fitView: 'all' }, offset: 10 },
    { mode: 'all', filters: {} }, { mode: 'all', filters: { company: ['Acme'] }, sort: { key: 'company', dir: 'asc' } }, { mode: 'active', filters: { searchText: ['roadmap'], fitView: 'all' } },
  ]
  it('gives the unkept answer on every click, in any order of clicks', () => {
    clearListBases()
    const kept = [...queries, ...[...queries].reverse()].map((q) => ask(rows, q))
    listBaseCache.off = true
    try {
      const unkept = [...queries, ...[...queries].reverse()].map((q) => ask(rows, q))
      kept.forEach((answer, i) => same(unkept[i], answer))
    } finally { listBaseCache.off = false }
  })

  it('does not serve an old list when an input is a new object with other data', () => {
    clearListBases()
    const before = ask(rows, { mode: 'active', filters: { fitView: 'all' }, limit: 100 })
    const changed = rows.map((row, i) => (i === 0 ? { ...row, title: 'Changed title' } : row))
    const after = ask(changed, { mode: 'active', filters: { fitView: 'all' }, limit: 100 })
    expect(JSON.stringify(after.rows)).toContain('Changed title')
    expect(JSON.stringify(before.rows)).not.toContain('Changed title')
  })

  it('Search over rows without text plus the matched terms gives the list built from the full text', () => {
    for (const terms of [['roadmap'], ['kubernetes', 'plain'], ['i'], ['nothing-matches'], ['stakeholders']]) {
      const filters = { searchText: terms, fitView: 'all' }
      for (const mode of ['active', 'all']) {
        const full = ask(rows, { mode, filters })
        const slim = ask(withoutText, { mode, filters, descriptions: matchedTerms(terms) })
        same(full, slim)
      }
    }
  })
})
