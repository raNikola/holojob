import { sourceLabel } from '../../modules/sources/sourceLabel.js'
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { ChevronDown, X } from 'lucide-react'
import TermsInput from '../ui/TermsInput'
import SelectField from '../ui/SelectField'
import MultiSelectDropdown from '../ui/MultiSelectDropdown'
import InfoTip from '../ui/InfoTip'
import SalaryFilter from './SalaryFilter'
import { APPLIED_FILTER, statusFilterLabel, statusFilterOptions } from '../../modules/applications/appliedFilter'
import {
  activeFilterChips,
  getCompanyOptions,
  moreFiltersCount,
  normalizeMultiFilter,
  normalizeTerms,
} from '../../modules/jobs/jobFilters'
import { salaryRangeOf } from '../../modules/jobs/salaryFilter'
import { CONTRACT_FILTER_OPTIONS } from '../../modules/jobs/contractWording'
import { FILTER_HELP } from '../../modules/jobs/filterHelp'
import { JOB_STATUSES } from '../../modules/jobs/jobStorage'
import { hasMatchScores } from '../../modules/jobs/matchScore'

const tip = (key, label) => <InfoTip text={FILTER_HELP[key]} label={`About ${label}`} />

/** A bar control without a visible label: the info icon sits right after it, so it stays reachable. */
function Tipped({ children, help, className }) {
  return <div className={`flex items-center gap-1 ${className}`}>{children}{help}</div>
}

function Checkbox({ label, help, checked, onChange, className = 'self-end pb-2.5' }) {
  return (
    <div className={`flex items-center gap-2 ${className}`}>
      <label className="flex items-center gap-2 text-sm text-stone-700 dark:text-stone-300">
        <input
          type="checkbox"
          checked={checked}
          onChange={(e) => onChange(e.target.checked)}
          className="rounded border-stone-300 text-teal-600 focus:ring-teal-500"
        />
        {label}
      </label>
      {help}
    </div>
  )
}

/**
 * One active-filter tag (owner brief 2026-12-10). The whole filter is removed by its x. A multi-select tag carries `detail`, the full list: shown on hover and on keyboard
 * focus (the label takes focus), so "Company: 3 selected" can be read in full. The label is truncated, so a long name never breaks the toolbar.
 */
function FilterChip({ chip, onRemove }) {
  const tipId = useId()
  return (
    <span className="group relative inline-flex max-w-full items-center gap-1 rounded-tag border border-teal-300 bg-teal-50 py-0.5 pl-2 pr-1 text-xs text-teal-900 dark:border-teal-800 dark:bg-teal-950 dark:text-teal-100">
      <span
        tabIndex={chip.detail ? 0 : undefined}
        aria-describedby={chip.detail ? tipId : undefined}
        title={chip.detail ? undefined : chip.label}
        className="max-w-[16rem] truncate focus:outline-none focus-visible:ring-2 focus-visible:ring-teal-500"
      >
        {chip.label}
      </span>
      {chip.detail && (
        <span id={tipId} role="tooltip" className="pointer-events-none absolute left-0 top-full z-30 mt-1 hidden w-max max-w-xs whitespace-normal break-words rounded-tag border border-stone-300 bg-white px-2 py-1 text-xs text-stone-800 shadow-lg group-focus-within:block group-hover:block dark:border-stone-600 dark:bg-stone-900 dark:text-stone-100">
          {chip.detail}
        </span>
      )}
      <button
        type="button"
        aria-label={`Remove filter ${chip.label}`}
        onClick={onRemove}
        className="rounded-tag p-0.5 hover:bg-teal-200 dark:hover:bg-teal-800"
      >
        <X className="h-3 w-3" aria-hidden="true" />
      </button>
    </span>
  )
}

// `facets` is the server list's answer (`counts.facets` of /api/jobs/list): the filter panel's option lists and counts, worked out where the whole list is. Without it
// they are worked out from `jobs`, as ever (the local list: demo data, no API).
export default function JobFilters({ filters, sites, providers, jobs, facets = null, applicationStore = null, activeList = false, basicProfile = null, onChange, top = null, clear = null }) {
  const showScoreFilters = facets ? facets.hasScores : hasMatchScores(jobs)
  const [moreOpen, setMoreOpen] = useState(false)
  // Until the open animation ends the extras clip their content; afterwards dropdowns may extend past the box.
  const [settled, setSettled] = useState(false)
  const settleTimer = useRef(null)
  useEffect(() => () => clearTimeout(settleTimer.current), [])
  const toggleMore = () => {
    clearTimeout(settleTimer.current)
    const next = !moreOpen
    setMoreOpen(next)
    const reduced = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    if (!next) setSettled(false)
    else if (reduced) setSettled(true)
    else {
      setSettled(false)
      settleTimer.current = setTimeout(() => setSettled(true), 220)
    }
  }
  const chips = activeFilterChips(filters)
  const salary = salaryRangeOf(filters)
  // Chips of filters that are not rendered (score filters without scores) are not counted in the toggle.
  const moreCount = moreFiltersCount(chips.filter((c) => showScoreFilters || ['provider', 'company', 'hideNoLongerListed', 'showNotOnBoard'].includes(c.key)))
  const companyOptions = useMemo(() => (facets ? facets.companyOptions : getCompanyOptions(jobs)), [jobs, facets])

  return (
    <div className="rounded-xl border border-stone-200 bg-white p-3 shadow-sm dark:border-stone-800 dark:bg-stone-900">
      {top}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Tipped className="min-w-[12rem] flex-[2_1_12rem]" help={tip('searchText', 'Search')}>
          <TermsInput key={`search-${activeList}`} id="filter-search" label="Search" noun="search term" terms={normalizeTerms(filters.searchText)} onChange={(v) => onChange({ searchText: v })} placeholder="Search title, company, description… (Enter adds)" />
        </Tipped>
        <Tipped className="min-w-[10rem] flex-[1.5_1_10rem]" help={tip('location', 'Location')}>
          <TermsInput key={`location-${activeList}`} id="filter-location" label="Location" noun="location" terms={normalizeTerms(filters.location)} onChange={(v) => onChange({ location: v })} placeholder="Location (Enter adds)" />
        </Tipped>
        <Tipped className="w-40 flex-none" help={tip('site', 'Source')}>
          <div className="min-w-0 flex-1">
            <MultiSelectDropdown
              ariaLabel="Source"
              selected={normalizeMultiFilter(filters.site)}
              onChange={(v) => onChange({ site: v })}
              options={sites}
              placeholder="All sources"
            />
          </div>
        </Tipped>
        <Tipped className="w-40 flex-none" help={tip('status', 'Status')}>
          <div className="min-w-0 flex-1">
            <SelectField
              id="filter-status"
              ariaLabel="Status"
              title="Status"
              value={filters.status}
              onChange={(v) => onChange({ status: v })}
              options={(facets ? facets.statusOptions : statusFilterOptions(JOB_STATUSES, jobs, applicationStore, { active: activeList })).map((value) => ({ value, label: statusFilterLabel(value, { legacyBesideTracker: true }) }))}
              placeholder="All statuses"
            />
          </div>
        </Tipped>
        <Checkbox
          className=""
          label="Remote only"
          help={tip('remoteOnly', 'Remote only')}
          checked={filters.remoteOnly}
          onChange={(v) => onChange({ remoteOnly: v })}
        />
        <div className="ml-auto flex items-center gap-4 text-sm">
          <button
            type="button"
            aria-expanded={moreOpen}
            aria-controls="more-filters"
            onClick={toggleMore}
            className="inline-flex items-center gap-1 text-stone-700 hover:text-teal-700 hover:underline dark:text-stone-300 dark:hover:text-teal-300"
          >
            More filters{moreCount > 0 ? ` (${moreCount})` : ''}
            <ChevronDown className={`h-4 w-4 transition-transform duration-200 motion-reduce:transition-none ${moreOpen ? 'rotate-180' : ''}`} aria-hidden="true" />
          </button>
          <button
            type="button"
            disabled={!clear?.enabled}
            onClick={() => clear?.onClear()}
            className="text-stone-600 hover:text-teal-700 hover:underline disabled:cursor-not-allowed disabled:opacity-40 disabled:no-underline dark:text-stone-400"
          >
            Clear all
          </button>
        </div>
      </div>
      {filters.status === APPLIED_FILTER && !applicationStore && (
        <p className="mt-2 text-xs text-stone-500">The application tracker has not loaded, so no job can be shown as applied.</p>
      )}

      {/* The extras stay mounted (drafts and focus survive); collapsed they are invisible, so Tab skips them. */}
      <div
        id="more-filters"
        className={`grid transition-[grid-template-rows,opacity,visibility] duration-200 ease-out motion-reduce:transition-none ${moreOpen ? 'visible grid-rows-[1fr] opacity-100' : 'invisible grid-rows-[0fr] opacity-0'}`}
      >
        <div className={`min-h-0 ${moreOpen && settled ? '' : 'overflow-hidden'}`}>
          {/* One grid: every field has its label above it, the same field height and the same gaps. Source stays in the bar above, Provider (the connector) is here. */}
          <div className="grid items-start gap-x-4 gap-y-3 pt-3 sm:grid-cols-2 lg:grid-cols-3">
            <MultiSelectDropdown
              label="Provider"
              labelExtra={tip('provider', 'Provider')}
              selected={normalizeMultiFilter(filters.provider)}
              onChange={(v) => onChange({ provider: v })}
              options={providers.map((value) => ({ value, label: sourceLabel(value) }))}
              placeholder="All providers"
            />
            <MultiSelectDropdown
              label="Company"
              labelExtra={tip('company', 'Company')}
              selected={normalizeMultiFilter(filters.company)}
              onChange={(v) => onChange({ company: v })}
              options={companyOptions}
              placeholder="All companies"
            />
            <Tipped className="min-w-0" help={tip('contractType', 'Contract type')}>
              <div className="min-w-0 flex-1">
                <SelectField
                  id="filter-contract-type"
                  ariaLabel="Contract type"
                  title="Contract type (wording detected in the ad)"
                  value={filters.contractType ?? ''}
                  onChange={(v) => onChange({ contractType: v })}
                  options={CONTRACT_FILTER_OPTIONS}
                  placeholder="Any contract wording"
                />
              </div>
            </Tipped>
            {showScoreFilters && (
              <SalaryFilter
                key={`salary-${activeList}`}
                className="min-w-0"
                from={salary.from}
                to={salary.to}
                includeUnknown={filters.salaryIncludeUnknown !== false}
                filters={filters}
                profile={basicProfile}
                onChange={onChange}
              />
            )}
            <fieldset className="col-span-full flex flex-wrap items-center gap-x-6 gap-y-2 border-t border-stone-200 pt-3 dark:border-stone-800">
              <legend className="sr-only">Visa and listing availability</legend>
              {showScoreFilters && (
                <Checkbox
                  className=""
                  label="Hide jobs that need a visa"
                  help={tip('hideNeedsVisa', 'Hide jobs that need a visa')}
                  checked={filters.hideNeedsVisa}
                  onChange={(v) => onChange({ hideNeedsVisa: v })}
                />
              )}
              <Checkbox
                className=""
                label="Show ads not on the company's board"
                help={tip('showNotOnBoard', "Show ads not on the company's board")}
                checked={Boolean(filters.showNotOnBoard)}
                onChange={(v) => onChange({ showNotOnBoard: v })}
              />
              <Checkbox
                className=""
                label="Hide jobs no longer listed"
                help={tip('hideNoLongerListed', 'Hide jobs no longer listed')}
                checked={Boolean(filters.hideNoLongerListed)}
                onChange={(v) => onChange({ hideNoLongerListed: v })}
              />
            </fieldset>
          </div>
        </div>
      </div>

      {chips.length > 0 && (
        <div className="mt-3 flex flex-wrap items-center gap-2" aria-label="Active filters">
          {chips.map((chip) => <FilterChip key={chip.key} chip={chip} onRemove={() => onChange(chip.patch)} />)}
        </div>
      )}
    </div>
  )
}
