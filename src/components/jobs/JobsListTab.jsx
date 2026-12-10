import { useEffect } from 'react'
import Alert from '../ui/Alert'
import JobEmptyState from './JobEmptyState'
import JobListControls from './JobListControls'
import JobFilters from './JobFilters'
import BulkActionsBar from './BulkActionsBar'
import JobTable from './JobTable'
import { ALL_SEARCH_NOTE } from '../../modules/jobs/jobListView'
import { shownCountText } from '../../modules/jobs/fitTabs'
import { CLEAR_ALL_FILTERS, normalizeTerms, userFiltersDiffer } from '../../modules/jobs/jobFilters'
import { PENDING_NOTICE } from '../../modules/jobs/jobStateClient'
import { BusyArea, LoadingState } from '../ui/Loading'
import { useDelayedFlag } from '../../hooks/useDelayedFlag'
import { Notify, useToast } from '../../context/ToastContext'
import { useFullWidth } from '../layout/ShellWidth'

// Said once per session, the first time a Search term is entered in History (owner brief 2026-12-10); the same sentence is in the Search info tooltip.
let historySearchToldInMemory = false
const SEARCH_TOLD_KEY = 'holojob:history-search-note'
function historySearchTold() {
  try { return historySearchToldInMemory || sessionStorage.getItem(SEARCH_TOLD_KEY) === '1' } catch { return historySearchToldInMemory }
}
function markHistorySearchTold() {
  historySearchToldInMemory = true
  try { sessionStorage.setItem(SEARCH_TOLD_KEY, '1') } catch { /* the in-memory flag is enough */ }
}

/**
 * The Jobs tab's list: the one toolbar (Active / History, the fit tabs, the filters, the count), the bulk bar and the table. The Jobs tab is the list and nothing else
 * (owner brief 2026-12-09): running, re-scoring and importing are on the Pipeline tab. Split out of JobDiscoveryScreen.jsx; `list` is `useJobList`'s answer and
 * `actions` is `useJobListActions`'s. `wait` is the holder's `{ first, busy }` (owner brief 2026-12-09): the first load (and an explicit Refresh) shows the loader instead
 * of the list; a new answer being made with rows held dims them under a bar, after about 150 ms, so a quick change does not flicker.
 */
export default function JobsListTab({ list, wait, actions, state, profile, pipelineApiAvailable, autoLoadNote, onFilterChange, onApply, onJobSelect, onAddFromRow }) {
  const {
    listMode, setListMode, seenRecentlyOnly, setSeenRecentlyOnly, reference, serverList, serverShown, facets, viewTotal, useComposed,
    baseRows, sites, providers, filteredJobs, fitState, filtersShown, selectedJobIds, hasJobs, routeEnabled, activeWindowDays, applicationStore, tableSort,
    onTableSort, statusError, pending, serverOn, allAds,
  } = list
  const { bulkRunning, handleStatusChange, handleJobUpdated, handleToggleSelect, handleToggleSelectAll, handleBulkTailor, handleBulkStatus } = actions
  useFullWidth() // the Jobs list keeps the whole width; the other Jobs tabs sit in the page box
  const busy = useDelayedFlag(Boolean(wait?.busy))
  const { toast } = useToast()
  // Loading is told by the loader, never by a control's absence: the toolbar below is always drawn (owner brief 2026-12-10), its counters say "…" meanwhile.
  const loading = Boolean(wait?.first) || (serverOn ? serverList.status === 'loading' : routeEnabled && allAds?.status === 'loading')
  const searchingHistory = listMode === 'all' && normalizeTerms(state.filters.searchText).length > 0
  useEffect(() => {
    if (!searchingHistory || historySearchTold()) return
    markHistorySearchTold()
    toast({ key: 'history-search-note', kind: 'edited', title: 'Search in History', detail: ALL_SEARCH_NOTE })
  }, [searchingHistory, toast])
  // Clear all (owner brief 2026-12-10) resets the user filters, and in History its "seen recently" box; never the view, the list options or the sort.
  const canClear = userFiltersDiffer(state.filters) || (listMode === 'all' && seenRecentlyOnly)
  const onClearAll = () => {
    onFilterChange(CLEAR_ALL_FILTERS)
    if (listMode === 'all') setSeenRecentlyOnly(false)
  }
  return (
    <>
    {!hasJobs && !wait?.first ? (
      <JobEmptyState />
    ) : (
      <div className="space-y-6 animate-fade-in">
        <JobFilters
          filters={filtersShown}
          top={(
            <JobListControls
              tabs={routeEnabled || Boolean(wait?.first)}
              loading={loading}
              mode={listMode}
              onMode={setListMode}
              recent={seenRecentlyOnly}
              onRecent={setSeenRecentlyOnly}
              windowDays={serverShown ? serverList.activeWindowDays : activeWindowDays}
              fit={fitState}
              onFitView={(view) => onFilterChange({ fitView: view })}
              shownText={shownCountText(serverShown ? serverList.total : filteredJobs.length, viewTotal, { loading })}
              note={autoLoadNote}
            />
          )}
          clear={{ enabled: canClear, onClear: onClearAll }} sites={sites} providers={providers} jobs={baseRows} facets={facets} applicationStore={applicationStore} activeList={listMode === 'active'} basicProfile={profile?.basicProfile} onChange={onFilterChange}
        />
        <BulkActionsBar
          selectedCount={selectedJobIds.size}
          running={bulkRunning}
          jobs={state.jobs}
          selectedJobIds={selectedJobIds}
          onTailorApply={() => handleBulkTailor({ applyOnly: true, limit: 50 })}
          onTailorP1={() => handleBulkTailor({ priority: 'P1', limit: 50 })}
          onMarkSaved={() => handleBulkStatus('saved')}
          onMarkRejected={() => handleBulkStatus('rejected')}
        />
        <Notify when={statusError} kind="failed" title="Failed to change status">{statusError}</Notify>
        {pending > 0 && <Alert variant="info">{PENDING_NOTICE(pending)}</Alert>}
        {wait?.first ? <LoadingState label="Loading jobs…" /> : (
        <BusyArea active={busy} label="Updating the list…">
        <JobTable
          jobs={filteredJobs}
          onStatusChange={handleStatusChange}
          onApply={onApply}
          apiAvailable={pipelineApiAvailable}
          onJobUpdated={handleJobUpdated}
          selectedJobIds={selectedJobIds}
          classView={useComposed}
          reference={reference}
          onAddFromRow={onAddFromRow}
          onToggleSelect={handleToggleSelect}
          onToggleSelectAll={handleToggleSelectAll}
          onJobSelect={onJobSelect}
          server={serverShown ? {
            loading: serverList.status === 'loading',
            total: serverList.total,
            pageSize: serverList.limit ?? serverList.rows.length,
            loadingMore: serverList.loadingMore,
            sort: tableSort,
            onSort: onTableSort,
            onShowMore: serverList.more,
            hasScores: Boolean(facets?.hasScores),
            hasProvider: (facets?.providers?.length ?? 0) > 0,
          } : null}
        />
        </BusyArea>
        )}
      </div>
    )}
    </>
  )
}
