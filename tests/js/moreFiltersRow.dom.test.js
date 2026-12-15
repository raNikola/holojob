// @vitest-environment jsdom
// More filters (owner brief 2026-12-15): Provider, Company, Contract and Salary are the four cells of ONE grid row; the grid is one column on a narrow screen, two on a
// medium one and four on a wide one, so the row wraps instead of growing the block. jsdom has no layout, so the structure and the responsive column rule are what is checked.
import React, { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeAll, describe, expect, it } from 'vitest'
import { CLEAR_ALL_FILTERS } from '../../src/modules/jobs/jobFilters.js'

let JobFilters
beforeAll(async () => {
  globalThis.React = React
  JobFilters = (await import('../../src/components/jobs/JobFilters.jsx')).default
})
const jobs = [{ jobId: '1', title: 'PM', company: 'Acme', provider: 'greenhouse', matchScore: 70, qualification: 'matched', matchPercent: 80 }]
const render = (filters = {}) => {
  const host = document.createElement('div')
  host.innerHTML = renderToStaticMarkup(createElement(JobFilters, { filters: { ...CLEAR_ALL_FILTERS, ...filters }, sites: [], providers: ['greenhouse'], jobs, onChange: () => {} }))
  return host
}

describe('More filters: one row of four', () => {
  it('Provider, Company, Contract and Salary are sibling cells of the same grid, in that order', () => {
    const host = render()
    const grid = host.querySelector('#more-filters .grid')
    const cells = [...grid.children].map((c) => c.textContent)
    const at = (word) => cells.findIndex((t) => t.includes(word))
    expect(grid.children[4].tagName).toBe('FIELDSET') // the checkboxes sit on their own full-width row under the four
    expect(grid.children.length).toBe(5)
    expect([at('Provider'), at('Company'), at('Contract'), at('Salary')]).toEqual([0, 1, 2, 3])
  })

  it('is one column when narrow, two when medium and four when wide, so a narrow screen wraps and the block does not grow', () => {
    const grid = render().querySelector('#more-filters .grid')
    const rule = grid.className.split(/\s+/).filter((c) => c.includes('grid-cols'))
    expect(rule).toEqual(['grid-cols-1', 'sm:grid-cols-2', 'xl:grid-cols-4'])
  })

  it('the Contract select is labelled "Contract", defaults to "Any" and keeps the full wording in its options and tag', () => {
    const host = render()
    const label = [...host.querySelectorAll('label')].find((l) => l.textContent === 'Contract')
    expect(label).toBeTruthy()
    const select = host.querySelector(`#${label.htmlFor}`)
    expect(select.value).toBe('')
    expect([...select.options].map((o) => o.textContent)).toEqual(['Any', 'Contractor / B2B wording', 'Employment wording', 'Both', 'Not stated'])
    expect(render({ contractType: 'contractor' }).textContent).toContain('Contract type: Contractor / B2B wording (wording detected)')
  })
})
