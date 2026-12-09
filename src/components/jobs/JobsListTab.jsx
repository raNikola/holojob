import Alert from '../ui/Alert'
import JobEmptyState from './JobEmptyState'
import JobListControls from './JobListControls'
import JobFilters from './JobFilters'
import BulkActionsBar from './BulkActionsBar'
import JobTable from './JobTable'
import { ALL_SEARCH_NOTE, OFF_LIST_NOTE, classOptions } from '../../modules/jobs/jobListView'
import { PENDING_NOTICE } from '../../modules/jobs/jobStateClient'
import { BusyArea, LoadingState } from '../ui/Loading'
import { useDelayedFlag } from '../../hooks/useDelayedFlag'
import { Notify } from '../../context/ToastContext'
import { useFullWidth } from '../layout/ShellWidth'

/**
 * The Jobs tab's list: the counts line, the Active / History switch, the filters, the bulk bar and the table. The Jobs tab is the list and nothing else
 * (owner brief 2026-12-09): running, re-scoring and importing are on the Pipeline tab. Split out of JobDiscoveryScreen.jsx; `list` is `useJobList`'s answer and
 * `actions` is `useJobListActions`'s. `wait` is the holder's `{ first, busy }` (owner brief 2026-12-09): the first load (and an explicit Refresh) shows the loader instead
 * of the list; a new answer being made with rows held dims them under a bar, after about 150 ms, so a quick change does not flicker.
 */
export default function JobsListTab({ list, wait, actions, state, profile, pipelineApiAvailable, autoLoadNote, onFilterChange, onApply, onJobSelect, onAddFromRow }) {
  const {
    listMode, setListMode, listClasses, setListClasses, seenRecentlyOnly, setSeenRecentlyOnly, reference, serverList, serverShown, facets, composedRows, useComposed,
    baseRows, sites, providers, filteredJobs, fitState, filtersShown, selectedJobIds, hasJobs, routeEnabled, activeWindowDays, applicationStore, tableSort,
    onTableSort, statusError, pending,
  } = list
  const { bulkRunning, handleStatusChange, handleJobUpdated, handleToggleSelect, handleToggleSelectAll, handleBulkTailor, handleBulkStatus } = actions
  useFullWidth() // the Jobs list keeps the whole width; the other Jobs tabs sit in the page box
  const busy = useDelayedFlag(Boolean(wait?.busy))
  if (wait?.first) return <LoadingState label="Loading jobs…" />
  return (
    <>
    {!hasJobs ? (
      <JobEmptyState />
    ) : (
      <div className="space-y-6 animate-fade-in">
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-stone-600 dark:text-stone-400">
          <span>{serverShown ? `${serverList.total} of ${serverList.counts?.baseTotal ?? serverList.total}` : `${filteredJobs.length} of ${baseRows.length}`} jobs shown</span>
          {autoLoadNote && <span className="text-xs text-teal-700 dark:text-teal-300">{autoLoadNote}</span>}
        </p>

        {routeEnabled && (
          <JobListControls
            mode={listMode}
            onMode={setListMode}
            options={serverShown ? serverList.counts?.classOptions ?? [] : (listMode === 'all' && composedRows ? classOptions(composedRows) : [])}
            classes={listClasses}
            onClasses={setListClasses}
            recent={seenRecentlyOnly}
            onRecent={setSeenRecentlyOnly}
            windowDays={serverShown ? serverList.activeWindowDays : activeWindowDays}
            fit={fitState}
            onFitView={(view) => onFilterChange({ fitView: view })}
          />
        )}

        <JobFilters filters={filtersShown} searchNote={useComposed && listMode === 'all' ? ALL_SEARCH_NOTE : null} offListDisabledNote={useComposed ? OFF_LIST_NOTE : null} sites={sites} providers={providers} jobs={baseRows} facets={facets} applicationStore={applicationStore} activeList={listMode === 'active'} basicProfile={profile?.basicProfile} onChange={onFilterChange} />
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
      </div>
    )}
    </>
  )
}
