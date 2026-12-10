// @vitest-environment jsdom
// Search and Location take up to three terms, each added with Enter (owner decision 2026-12-10). The matching rule is in jobFilterPanel.test.js.
import { describe, expect, it } from 'vitest'
import { createElement, act, useState } from 'react'
import { createRoot } from 'react-dom/client'
import TermsInput, { LIMIT_HINT } from '../../src/components/ui/TermsInput.jsx'
import { DEFAULT_FILTERS, JOBS_STORAGE_KEY, loadJobs } from '../../src/modules/jobs/jobStorage.js'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

async function mount(initial = []) {
  const seen = { terms: initial }
  function Host() {
    const [terms, setTerms] = useState(initial)
    seen.terms = terms
    return createElement(TermsInput, { id: 't', label: 'Search', terms, onChange: setTerms, placeholder: 'p' })
  }
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  await act(async () => root.render(createElement(Host)))
  const input = container.querySelector('input')
  const key = (k) => act(async () => { input.dispatchEvent(new window.KeyboardEvent('keydown', { key: k, bubbles: true })) })
  const type = (value) => act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(input, value)
    input.dispatchEvent(new window.Event('input', { bubbles: true }))
  })
  return { container, seen, key, type, input, done: () => act(async () => root.unmount()) }
}

describe('TermsInput', () => {
  it('adds a term with Enter, takes at most three, and says why the fourth is refused', async () => {
    const t = await mount()
    for (const word of ['one', 'two', 'three']) { await t.type(word); await t.key('Enter') }
    expect(t.seen.terms).toEqual(['one', 'two', 'three'])
    await t.type('four'); await t.key('Enter')
    expect(t.seen.terms).toEqual(['one', 'two', 'three'])
    expect(t.container.textContent).toContain(LIMIT_HINT)
    await t.done()
  })

  it('Backspace on the empty input removes the last term; on a typed word it does not', async () => {
    const t = await mount(['a', 'b'])
    await t.type('x'); await t.key('Backspace')
    expect(t.seen.terms).toEqual(['a', 'b'])
    await t.type(''); await t.key('Backspace')
    expect(t.seen.terms).toEqual(['a'])
    await t.done()
  })

  it('the x of a tag removes that tag only; a repeated word is not added twice', async () => {
    const t = await mount(['a', 'b'])
    await act(async () => { t.container.querySelector('button[aria-label="Remove Search a"]').click() })
    expect(t.seen.terms).toEqual(['b'])
    await t.type('B'); await t.key('Enter')
    expect(t.seen.terms).toEqual(['b'])
    await t.done()
  })
})

describe('saved filter state', () => {
  it('a single string saved before the tags loads as one term, and the removed filters do not load', () => {
    localStorage.setItem(JOBS_STORAGE_KEY, JSON.stringify({ jobs: [], filters: { searchText: 'chef', location: 'Niš', priority: ['P1'], minScore: '50', matchLabel: 'Good', showOffList: true, remoteOnly: true } }))
    const { filters } = loadJobs()
    expect(filters.searchText).toEqual(['chef'])
    expect(filters.location).toEqual(['Niš'])
    expect(filters.remoteOnly).toBe(true)
    for (const gone of ['priority', 'minScore', 'matchLabel', 'showOffList']) expect(Object.hasOwn(filters, gone)).toBe(false)
    expect(Object.keys(filters).sort()).toEqual(Object.keys({ ...DEFAULT_FILTERS }).sort())
    localStorage.removeItem(JOBS_STORAGE_KEY)
  })
})
