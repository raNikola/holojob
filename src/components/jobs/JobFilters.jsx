import { sourceLabel } from '../../modules/sources/sourceLabel.js'
import { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, X } from 'lucide-react'
import Input from '../ui/Input'
import SelectField from '../ui/SelectField'
import MultiSelectDropdown from '../ui/MultiSelectDropdown'
import InfoTip from '../ui/InfoTip'
import SalaryFilter from './SalaryFilter'
import { APPLIED_FILTER, statusFilterLabel, statusFilterOptions } from '../../modules/applications/appliedFilter'
import {
  CLEAR_ALL_FILTERS,
  activeFilterChips,
  countByValue,
  getCompanyOptions,
  moreFiltersCount,
  normalizeMultiFilter,
} from '../../modules/jobs/jobFilters'
import { salaryRangeOf } from '../../modules/jobs/salaryFilter'
import { FILTER_HELP } from '../../modules/jobs/filterHelp'
import { JOB_STATUSES } from '../../modules/jobs/jobStorage'
import { ROLE_CLASS_SELECT } from '../../modules/jobs/roleClass'
import { MATCH_LABELS, PRIORITIES, hasMatchScores } from '../../modules/jobs/matchScore'

const SHOWN_PRIORITIES = PRIORITIES.filter((p) => p !== 'Reject')
const tip = (key, label) => <InfoTip text={FILTER_HELP[key]} label={`About ${label}`} />

/** A bar control without a visible label: the info icon sits right after it, so it stays reachable. */
function Tipped({ children, help, className }) {
  return <div className={`flex items-center gap-1 ${className}`}>{children}{help}</div>
}

function Checkbox({ label, help, checked, onChange, className = 'self-end pb-2.5', disabledNote = null }) {
  return (
    <div className={`flex items-center gap-2 ${className}`}>
      <label className={`flex items-center gap-2 text-sm ${disabledNote ? 'text-stone-400' : 'text-stone-700 dark:text-stone-300'}`} title={disabledNote ?? undefined}>
        <input
          type="checkbox"
          disabled={Boolean(disabledNote)}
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

// `facets` is the server list's answer (`counts.facets` of /api/jobs/list): the filter panel's option lists and counts, worked out where the whole list is. Without it
// they are worked out from `jobs`, as ever (the local list: demo data, no API).
export default function JobFilters({ filters, sites, providers, jobs, facets = null, applicationStore = null, activeList = false, basicProfile = null, onChange, searchNote = null, offListDisabledNote = null }) {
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
  const moreCount = moreFiltersCount(chips.filter((c) => showScoreFilters || ['provider', 'company', 'hideNoLongerListed', 'showNotOnBoard', 'showOffList'].includes(c.key)))
  const priorityOptions = useMemo(
    () => (facets ? facets.priorityCounts : countByValue(jobs, 'priority', SHOWN_PRIORITIES)).map(({ value, count }) => ({ value, label: `${value} (${count})` })),
    [jobs, facets],
  )

  const companyOptions = useMemo(() => (facets ? facets.companyOptions : getCompanyOptions(jobs)), [jobs, facets])

  return (
    <div className="rounded-xl border border-stone-200 bg-white p-3 shadow-sm dark:border-stone-800 dark:bg-stone-900">
      {searchNote && <p className="mb-2 text-xs text-stone-500 dark:text-stone-400">{searchNote}</p>}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Tipped className="min-w-[10rem] flex-[2_1_10rem]" help={tip('searchText', 'Search')}>
          <Input
            className="min-w-0 flex-1"
            id="filter-search"
            aria-label="Search"
            title="Search"
            value={filters.searchText}
            onChange={(e) => onChange({ searchText: e.target.value })}
            placeholder="Search title, company, description…"
          />
        </Tipped>
        <Tipped className="min-w-[8rem] flex-[1.5_1_8rem]" help={tip('location', 'Location')}>
          <Input
            className="min-w-0 flex-1"
            id="filter-location"
            aria-label="Location"
            title="Location"
            value={filters.location}
            onChange={(e) => onChange({ location: e.target.value })}
            placeholder="Location"
          />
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
        {showScoreFilters && (
          <>
            <Tipped className="w-40 flex-none" help={tip('priority', 'Priority')}>
              <div className="min-w-0 flex-1">
                <MultiSelectDropdown
                  ariaLabel="Priority"
                  selected={normalizeMultiFilter(filters.priority)}
                  onChange={(v) => onChange({ priority: v })}
                  options={priorityOptions}
                  placeholder="All priorities"
                />
              </div>
            </Tipped>
            <Tipped className="w-[7.5rem] flex-none" help={tip('minScore', 'Min score')}>
              <Input
                className="min-w-0 flex-1"
                id="filter-min-score"
                aria-label="Min score"
                title="Min score"
                type="number"
                min={0}
                max={100}
                value={filters.minScore}
                onChange={(e) => onChange({ minScore: e.target.value })}
                placeholder="Min score"
              />
            </Tipped>
          </>
        )}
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
            disabled={chips.length === 0}
            onClick={() => onChange(CLEAR_ALL_FILTERS)}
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
          <div className="flex flex-wrap items-start gap-x-3 gap-y-2 pt-3">
            <div className="min-w-[10rem] flex-[1_1_10rem]">
              <MultiSelectDropdown
                label="Provider"
                labelExtra={tip('provider', 'Provider')}
                selected={normalizeMultiFilter(filters.provider)}
                onChange={(v) => onChange({ provider: v })}
                options={providers.map((value) => ({ value, label: sourceLabel(value) }))}
                placeholder="All providers"
              />
            </div>
            <div className="min-w-[10rem] flex-[1_1_10rem]">
              <MultiSelectDropdown
                label="Company"
                labelExtra={tip('company', 'Company')}
                selected={normalizeMultiFilter(filters.company)}
                onChange={(v) => onChange({ company: v })}
                options={companyOptions}
                placeholder="All companies"
              />
            </div>
            {showScoreFilters && (
              <>
                <div className="min-w-[9rem] flex-[1_1_9rem]">
                  <SelectField
                    id="filter-match-label"
                    label="Match label"
                    labelExtra={tip('matchLabel', 'Match label')}
                    value={filters.matchLabel}
                    onChange={(v) => onChange({ matchLabel: v })}
                    options={MATCH_LABELS}
                    placeholder="All labels"
                  />
                </div>
                <div className="min-w-[9rem] flex-[1_1_9rem]">
                  <SelectField
                    id="filter-role-class"
                    label="Role class"
                    labelExtra={tip('roleClass', 'Role class')}
                    value={filters.roleClass || ''}
                    onChange={(v) => onChange({ roleClass: v })}
                    options={ROLE_CLASS_SELECT}
                    placeholder="All roles"
                  />
                </div>
                <SalaryFilter
                  className="w-[22rem] max-w-full flex-none"
                  from={salary.from}
                  to={salary.to}
                  includeUnknown={filters.salaryIncludeUnknown !== false}
                  filters={filters}
                  profile={basicProfile}
                  onChange={onChange}
                />
              </>
            )}
            {/* The pair sits beside the Salary row on wide windows (top spacer = label row plus half the difference of input and checkbox heights, so they are centred on the input row); as a pair under the extras when they wrap. */}
            <div className="flex min-w-[26rem] max-w-full flex-[1_1_auto] flex-wrap items-center gap-x-5 gap-y-2 min-[1280px]:pt-[2.3rem]">
              {/* Wide windows: the visa box is centred in its half, the other sits at the right end; wrapped, both stay left. */}
              {showScoreFilters && (
                <div className="flex items-center min-[1280px]:flex-1 min-[1280px]:justify-center">
                  <Checkbox
                    className=""
                    label="Hide jobs that need a visa"
                    help={tip('hideNeedsVisa', 'Hide jobs that need a visa')}
                    checked={filters.hideNeedsVisa}
                    onChange={(v) => onChange({ hideNeedsVisa: v })}
                  />
                </div>
              )}
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2 min-[1280px]:flex-1 min-[1280px]:justify-end">
                <Checkbox
                  className=""
                  label="Show jobs absent from current results"
                  help={tip('showOffList', 'Show jobs absent from current results')}
                  checked={Boolean(filters.showOffList)}
                  onChange={(v) => onChange({ showOffList: v })}
                  disabledNote={offListDisabledNote}
                />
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
              </div>
            </div>
          </div>
        </div>
      </div>

      {chips.length > 0 && (
        <div className="mt-3 flex flex-wrap items-center gap-2" aria-label="Active filters">
          {chips.map((chip) => (
            <span key={chip.key} className="inline-flex items-center gap-1 rounded-full border border-teal-300 bg-teal-50 py-0.5 pl-2.5 pr-1 text-xs text-teal-900 dark:border-teal-800 dark:bg-teal-950 dark:text-teal-100">
              {chip.label}
              <button
                type="button"
                aria-label={`Remove filter ${chip.label}`}
                onClick={() => onChange(chip.patch)}
                className="rounded-full p-0.5 hover:bg-teal-200 dark:hover:bg-teal-800"
              >
                <X className="h-3 w-3" aria-hidden="true" />
              </button>
            </span>
          ))}
        </div>
      )}
    </div>
  )
}
