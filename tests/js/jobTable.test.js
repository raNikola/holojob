// The Jobs table on a long list (slice S5e3b): one layout, the whole list sorted before a batch is taken, selection across batches.
// The repo has no DOM for tests, so markup is server-rendered and clicks are the pure state functions behind them.
import fs from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import FitScore from '../../src/components/jobs/FitScore.jsx'
import FitTier from '../../src/components/jobs/FitTier.jsx'
import JobTable from '../../src/components/jobs/JobTable.jsx'
import {
  closedLast, defaultOrder, everySelected, selectionFor, toggleAllSelected, toggleSelected,
} from '../../src/modules/jobs/jobTableModel.js'
import { getDefaultJobsState, saveJobs, updateFilters } from '../../src/modules/jobs/jobStorage.js'
import { withFit } from './setup/fitFixture.js'

// Cards hold the tailoring tools, which need the profile; they are not what is tested here.
vi.mock('../../src/components/jobs/JobTailorActions.jsx', () => ({ default: () => null }))

afterEach(() => vi.unstubAllGlobals())

const job = (n, extra = {}) => withFit({ jobId: `j${n}`, title: `Ad ${n}`, company: 'Acme', location: 'Remote', jobUrl: `https://x.example/${n}`, provider: 'jobspy', status: 'new', matchScore: 50, matchLabel: 'Good', ...extra })
// The default order inside a tier is newest first, so the rows carry a falling posting date: the list keeps its index order.
const list = (count) => Array.from({ length: count }, (_, n) => job(n, { datePosted: new Date(Date.UTC(2026, 0, 1) + (5000 - n) * 86400000).toISOString() }))
const viewport = (matches) => vi.stubGlobal('matchMedia', () => ({ matches, addEventListener() {}, removeEventListener() {} }))
const render = (jobs, props = {}) => renderToStaticMarkup(createElement(JobTable, { jobs, onStatusChange() {}, onJobSelect() {}, onToggleSelect() {}, onToggleSelectAll() {}, ...props }))
const count = (html, text) => html.split(text).length - 1

describe('one layout', () => {
  it('a wide window mounts only the table', () => {
    viewport(true)
    const html = render(list(3))
    expect(count(html, '<table')).toBe(1)
    expect(count(html, '<tr')).toBe(5) // the header, one group heading, three ads
    expect(html).not.toContain('Open link')
  })

  it('a narrow window mounts only the cards', () => {
    viewport(false)
    const html = render(list(3))
    expect(html).not.toContain('<table')
    expect(count(html, 'Open link')).toBe(3)
  })

  it('it asks for the width the layouts have always switched at', () => {
    const asked = []
    vi.stubGlobal('matchMedia', (query) => { asked.push(query); return { matches: true, addEventListener() {}, removeEventListener() {} } })
    render(list(1))
    expect(asked[0]).toBe('(min-width: 768px)')
  })

  it('with no matchMedia it falls back to the table', () => {
    expect(render(list(1))).toContain('<table')
  })

  it.each([[true], [false]])('rows keep their actions and labels (wide: %s)', (wide) => {
    viewport(wide)
    const html = render([job(1)])
    for (const text of ['Ad 1', 'Acme', 'aria-label="Save"', 'aria-label="Reject"', 'type="checkbox"']) expect(html).toContain(text)
  })
})

describe('paging: the whole list is sorted, then a batch is taken', () => {
  it('a row that sorts first is in the first batch wherever it sits in the list', () => {
    viewport(true)
    const jobs = list(3500)
    jobs[3200] = job(3200, { matchScore: 80, jobopsScore: 100, title: 'The best ad' })
    const html = render(jobs)
    expect(html).toContain('The best ad')
    expect(html.indexOf('The best ad')).toBeLessThan(html.indexOf('Ad 0<'))
  })

  it('a row that sorts last is shown too: the table cuts nothing itself (the server pages its own list)', () => {
    viewport(true)
    const jobs = list(500)
    jobs[0] = job(0, { blockedBy: [{ kind: 'language', text: 'needs German' }], title: 'The worst ad' })
    expect(render(jobs)).toContain('The worst ad')
  })

  it('shows every row it is given and N of N, with no button: the list without a server is small', () => {
    viewport(true)
    const html = render(list(350))
    expect(count(html, '<tr')).toBe(352) // the header, one group heading, every ad
    expect(html).toContain('Showing 350 of 350')
    expect(html).not.toContain('more</button>')
  })

  it('the Provider column is judged on the whole list', () => {
    viewport(true)
    const jobs = list(150).map((j) => ({ ...j, provider: '', site: '' }))
    jobs[149] = { ...jobs[149], blockedBy: [{ kind: 'language', text: 'needs German' }], provider: 'greenhouse', title: 'Last in the sort' }
    const html = render(jobs)
    expect(html).toContain('Last in the sort')
    expect(html).toContain('Provider')
  })
})

describe('selection', () => {
  const start = toggleSelected(null, 'f', 'a')

  it('is a Set, and toggles', () => {
    expect(selectionFor(start, 'f')).toEqual(new Set(['a']))
    expect(selectionFor(toggleSelected(start, 'f', 'b'), 'f')).toEqual(new Set(['a', 'b']))
    expect(selectionFor(toggleSelected(start, 'f', 'a'), 'f')).toEqual(new Set())
  })

  it('does not change the state it is given', () => {
    toggleSelected(start, 'f', 'b')
    expect(selectionFor(start, 'f')).toEqual(new Set(['a']))
  })

  it('a filter change resets it: the key is the filters alone', () => {
    expect(selectionFor(start, 'other filters')).toEqual(new Set())
    expect(selectionFor(toggleSelected(start, 'other filters', 'b'), 'other filters')).toEqual(new Set(['b']))
  })

  it('a selected row stays checked when more rows load and when it moves', () => {
    viewport(true)
    const selected = new Set(['j1'])
    const checked = (html) => count(html, 'checked=""')
    expect(checked(render(list(150), { selectedJobIds: selected }))).toBe(1)
    const later = new Set(['j149'])
    expect(checked(render(list(150), { selectedJobIds: later }))).toBe(1) // every row is shown, wherever it sorts
  })

})

describe('select all means every filtered row', () => {
  const ids = list(350).map((j) => j.jobId)

  it('selects all of them, shown or not, and replaces what was selected', () => {
    const selected = selectionFor(toggleAllSelected(toggleSelected(null, 'f', 'gone'), 'f', ids), 'f')
    expect(selected.size).toBe(350)
    expect(selected.has('j349')).toBe(true)
    expect(selected.has('gone')).toBe(false)
  })

  it('with all of them selected, it clears', () => {
    const all = toggleAllSelected(null, 'f', ids)
    expect(selectionFor(toggleAllSelected(all, 'f', ids), 'f').size).toBe(0)
  })

  it('a selection of the same size that is not the same rows is not "all"', () => {
    const other = new Set(ids.map((id) => `${id}x`))
    expect(everySelected(other, ids)).toBe(false)
    expect(selectionFor(toggleAllSelected({ key: 'f', ids: other }, 'f', ids), 'f').size).toBe(350)
  })

  it('an empty list is never "all selected"', () => {
    expect(everySelected(new Set(), [])).toBe(false)
  })

  it('every row on screen selected is not all of them', () => {
    viewport(true)
    const html = render(list(350), { selectedJobIds: new Set(list(100).map((j) => j.jobId)) })
    expect(html).not.toContain('Select all 350 filtered jobs</button>')
    expect(html).not.toContain('Clear selection')
    expect(count(html, 'checked=""')).toBe(100)
  })

  it('the screen hands it every filtered row', () => {
    expect(fs.readFileSync('src/components/jobs/JobDiscoveryScreen.jsx', 'utf-8')).toContain('toggleAllSelected(prev, filterKey, selectableIds(filteredJobs))')
  })

})

describe('FitScore', () => {
  const score = (props) => renderToStaticMarkup(createElement(FitScore, props))

  it('with no score it still shows a dash unless told otherwise', () => {
    expect(score({})).toContain('>—<')
    expect(score({ score: null })).toContain('>—<')
  })

  it('a score ignores it', () => {
    const html = score({ score: 70, label: 'Good', emptyLabel: 'Not scored' })
    expect(html).toContain('70')
    expect(html).not.toContain('Not scored')
  })

  it('a score of 0 is a score', () => {
    expect(score({ score: 0, emptyLabel: 'Not scored' })).not.toContain('Not scored')
  })

})

describe('storage', () => {
  const sources = ['src/components/jobs/JobTable.jsx', 'src/modules/jobs/jobTableModel.js', 'src/hooks/useMediaQuery.js']

  it.each(sources)('%s names no storage and no writer', (file) => {
    const code = fs.readFileSync(file, 'utf-8')
    for (const word of ['localStorage', 'sessionStorage', 'saveJobs', 'patchJob', 'addJobIfAbsent']) expect(code).not.toContain(word)
  })

  it('rendering and selecting touch no storage', () => {
    const touch = vi.fn(() => { throw new Error('storage was touched') })
    vi.stubGlobal('localStorage', { getItem: touch, setItem: touch, removeItem: touch })
    viewport(true)
    render(list(150), { selectedJobIds: new Set(['j1']) })
    toggleAllSelected(toggleSelected(null, 'k', 'a'), 'k', ['a', 'b'])
    expect(touch).not.toHaveBeenCalled()
  })

  it('selection and paging state stay out of what is saved', () => {
    const screen = fs.readFileSync('src/components/jobs/JobDiscoveryScreen.jsx', 'utf-8')
    expect(screen).toContain('const [selection, setSelection] = useState(null)')
    expect(fs.readFileSync('src/modules/jobs/jobStorage.js', 'utf-8')).not.toMatch(/selection|paging/i)
  })

  it('a filter change keeps its persistence, and the stored jobs stay byte-identical', () => {
    const saved = new Map()
    const storage = { setItem: (key, value) => saved.set(key, value) }
    const state = { ...getDefaultJobsState(), jobs: list(3).map((j) => ({ ...j, status: 'saved', outreach: { contacts: [{ name: 'x' }] } })) }
    saveJobs(state, storage)
    const [key] = saved.keys()
    const before = JSON.parse(saved.get(key))
    saveJobs(updateFilters(state, { searchText: 'pm' }), storage)
    const after = JSON.parse(saved.get(key))
    expect(after.filters.searchText).toBe('pm')
    expect(JSON.stringify(after.jobs)).toBe(JSON.stringify(before.jobs))
  })
})

describe('closed ads and the sort', () => {
  it('the default sort puts open ads first, whatever the score', () => {
    const rows = [job(1, { matchScore: 90, class: 'closed' }), job(2, { matchScore: 50, class: 'found' }), job(3, { matchScore: 70, isClosed: true }), job(4, { matchScore: 60 })]
    expect(closedLast(rows).map((row) => row.jobId)).toEqual(['j2', 'j4', 'j1', 'j3'])
  })

  it('the route\'s class wins over a stored mark', () => {
    const rows = [job(1, { class: 'found', isClosed: true }), job(2)]
    expect(closedLast(rows).map((row) => row.jobId)).toEqual(['j1', 'j2'])
  })

})

describe('the Apply by column', () => {
  const reference = new Date(2026, 10, 8, 12).getTime()

  it('the default sort is the ranking, not the deadline', () => {
    viewport(true)
    const html = render([job(1, { matchScore: 40, jobopsScore: 20, applyDeadline: '2026-11-08', title: 'Urgent low' }), job(2, { matchScore: 90, jobopsScore: 90, title: 'No date high' })], { reference })
    expect(html.indexOf('No date high')).toBeLessThan(html.indexOf('Urgent low'))
  })

})

describe('the default order is the job-ops score, then neutral: the old score takes no part', () => {
  const ids = (rows) => defaultOrder(rows).map((row) => row.jobId)

  it('orders rows of one tier by date, then jobId, whatever their Fit Score or score before caps', () => {
    const rows = [
      job('b', { matchScore: 45, scoreBeforeCaps: 70, datePosted: '2026-11-01' }),
      job('a', { matchScore: 54, scoreBeforeCaps: 99, datePosted: '2026-11-01' }),
      job('c', { matchScore: 40, datePosted: '2026-11-05' }),
      job('d', { matchScore: 50 }),
    ]
    expect(ids(rows)).toEqual(['jc', 'ja', 'jb', 'jd'])
  })

  it('never lifts an ad without a job-ops score over a scored one, whatever its old score or date', () => {
    const rows = [job(1, { matchScore: 90, datePosted: '2026-11-09' }), job(2, { matchScore: undefined }), job(3, { matchScore: 40, jobopsScore: 30, datePosted: '2020-01-01' })]
    expect(ids(rows)).toEqual(['j3', 'j1', 'j2'])
  })

  it('the default sort breaks job-ops score ties in the neutral order', () => {
    viewport(true)
    const rows = [job('b', { matchScore: 60, jobopsScore: 60, datePosted: '2026-11-01' }), job('a', { matchScore: 69, jobopsScore: 60, datePosted: '2026-11-02' }), job('c', { matchScore: 80, jobopsScore: 90 })]
    const html = render(rows)
    expect(html.indexOf('Ad c<')).toBeLessThan(html.indexOf('Ad a<'))
    expect(html.indexOf('Ad a<')).toBeLessThan(html.indexOf('Ad b<'))
  })
})

describe('the list shows the job-ops fit chip, not the old score (owner decision 2026-12-01)', () => {
  const cell = (row) => renderToStaticMarkup(createElement(FitTier, { job: row }))

  it('shows "Fit N" from the job-ops score and neither the old score nor the band name or a P3 category', () => {
    const html = cell(job(1, { matchScore: 77, matchLabel: 'Strong', jobopsScore: 82, jobopsCurrent: true, fitCategory: 'Excellent' }))
    expect(html).toContain('Fit 82')
    expect(html).not.toContain('77')
    expect(html).not.toContain('>Strong<')
    expect(html).not.toContain('Excellent')
    expect(html).not.toContain('Stale')
  })

  it('marks a stale answer, and an ad without a job-ops score is Not scored whatever its old score or P3 category', () => {
    expect(cell(job(1, { jobopsScore: 70, jobopsCurrent: false }))).toContain('Stale')
    const none = cell(job(2, { matchScore: 95, fitCategory: 'Excellent' }))
    expect(none).toContain('Not scored')
    expect(none).not.toContain('Excellent')
  })

  it('a table of rated ads carries no old score digits or band chips', () => {
    viewport(true)
    const html = render([job(1, { matchScore: 77, matchLabel: 'Strong', priority: 'P1', applyRecommendation: 'Apply', jobopsScore: 81 })])
    expect(html).toContain('Fit 81')
    expect(html).not.toMatch(/>77</)
    expect(html).not.toContain('>P1<')
  })

  it('blocked and unread ads say so instead of showing a tier', () => {
    expect(cell(job(1, { matchScore: 90, blockedBy: [{ kind: 'location', text: 'x' }] }))).toContain('Blocked')
    expect(cell(job(2, { matchScore: undefined, matchLabel: 'Not read', readStatus: 'not_read' }))).toContain('Not read')
  })
})
