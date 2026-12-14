import { useCallback, useRef, useState } from 'react'
import { stripDisplayFields } from './allAds'
import { adoptRows } from './workedRows'
import { selectableIds } from './jobListView'
import { toggleAllSelected, toggleSelected } from './jobTableModel'
import { runTailor } from './pipelineRunner'
import { jobMatchKey } from './jobStorage'
import { clearPending, confirmPending, writeJobState, writeJobStates } from './jobStateClient'
import { importJobsFromFile, updateJobRecord, updateJobStatus } from './jobStorage'
import { tailoredRows } from './screenLoad'
import { jobStatusLabel } from './manualJob'
import { useToast } from '../../context/ToastContext'

// The Jobs list's handlers: a status, a bulk action, select-all. Split out of JobDiscoveryScreen.jsx (owner brief 2026-12-09), moved as it was.
export function useJobListActions({ list, state, setState, profile, setSelectedJob }) {
  const { setSelection, serverOn, setStatusError, serverList, serverShown, serverRows, refreshList, filteredJobs, filterKey, selectedJobIds } = list
  const [bulkRunning, setBulkRunning] = useState(false)
  const { toast } = useToast()

  const handleStatusChange = useCallback(async (jobId, status) => {
    const stored = state.jobs.find((j) => j.jobId === jobId)
    const job = stored ?? (serverShown ? serverRows?.find((row) => row.jobId === jobId) : null)
    if (!job) return
    try {
      // The row shows the new status at once (optimistic); a failed write takes it off again, so the icon rolls back, and says so once.
      await writeJobState(job, { status }, { optimistic: true })
      setStatusError(null)
      toast({ kind: 'edited', title: 'Marked job', item: job.title || job.jobId, detail: jobStatusLabel(status) || 'Mark cleared' })
    } catch (e) {
      // The server is the single source of truth: any failed write (unreachable included) changes nothing and says so.
      setStatusError(`The status was not saved: ${e.message}`)
      return
    }
    // A row only the server holds has no stored copy to change: the server's job state is the record, and the list is read again where it stands; the row keeps showing
    // the change until that answer is in. A stored row carries the status itself.
    if (stored) {
      setState((prev) => ({
        ...prev,
        jobs: updateJobStatus(prev.jobs, jobId, status),
      }))
      clearPending(job)
    } else if (serverShown) {
      confirmPending(job, serverList.revision) // it stays until a list read made after this write has arrived, whatever view the owner is in by then
      refreshList()
    } else {
      try { await refreshList() } finally { clearPending(job) }
    }
    setSelectedJob((prev) => (prev?.jobId === jobId ? { ...prev, status } : prev))
  }, [state.jobs, serverShown, serverRows, serverList.revision, refreshList, setSelectedJob, setState, setStatusError, toast])

  const handleJobUpdated = useCallback((updatedJob) => {
    setState((prev) => ({
      ...prev,
      jobs: updateJobRecord(prev.jobs, updatedJob.jobId, stripDisplayFields(updatedJob)), // the row may be a composed one
    }))
    setSelectedJob((prev) => (prev?.jobId === updatedJob.jobId ? updatedJob : prev))
  }, [setSelectedJob, setState])

  const handleToggleSelect = useCallback((jobId) => {
    setSelection((prev) => toggleSelected(prev, filterKey, jobId))
  }, [filterKey, setSelection])

  // The match keys select-all got for ads this browser has no row for (`{ jobId: key }`).
  const serverKeys = useRef({})

  const handleToggleSelectAll = useCallback(async () => {
    if (!serverShown) {
      setSelection((prev) => toggleAllSelected(prev, filterKey, selectableIds(filteredJobs)))
      return
    }
    // The ads of every page, not only the ones loaded: the server names them.
    const everyone = await serverList.ids()
    if (everyone.error) {
      setStatusError(`Select all did not work: ${everyone.error}`)
      return
    }
    // Every ad of the list, the ones only the server holds too: a status goes to the server's job state. Their match keys are kept for the write.
    serverKeys.current = { ...serverKeys.current, ...everyone.keys }
    setSelection((prev) => toggleAllSelected(prev, filterKey, everyone.selectableIds))
  }, [serverShown, serverList.ids, filteredJobs, filterKey]) // eslint-disable-line react-hooks/exhaustive-deps

  // The bulk buttons only open the confirm dialog; `runBulkTailor` runs when its own button is pressed.
  const [tailorAsk, setTailorAsk] = useState(null)
  const handleBulkTailor = useCallback((opts) => setTailorAsk(opts), [])

  const runBulkTailor = useCallback(async (opts, mode) => {
    setTailorAsk(null)
    setBulkRunning(true)
    try {
      const result = await runTailor({ ...opts, profile, ...mode })
      if (result.payload && serverOn) {
        // The documents just made are the owner's work: those ads are taken into the browser's list, the rest of the scored list stays on the server.
        setState((prev) => ({ ...prev, jobs: adoptRows(prev.jobs, tailoredRows(result.payload)), meta: result.payload.meta || prev.meta, importedAt: new Date().toISOString() }))
      } else if (result.payload) {
        setState((prev) => {
          const next = importJobsFromFile(result.payload, prev)
          return { ...next, meta: result.payload.meta || next.meta }
        })
      }
    } finally {
      setBulkRunning(false)
    }
  }, [profile, serverOn, setState])

  // Mark saved / rejected on every selected ad, the server-only ones included: one batched request to the server's job state, written first like a single row's.
  // A failed write changes nothing. Rows stored in the browser follow the server's answer; the rest are read again from the server.
  const handleBulkStatus = useCallback(async (status) => {
    const storedIds = new Set(state.jobs.map((job) => job.jobId))
    const known = new Map([...(serverRows ?? []), ...filteredJobs].map((row) => [row.jobId, row]))
    const items = []
    for (const jobId of selectedJobIds) {
      const row = state.jobs.find((job) => job.jobId === jobId) ?? known.get(jobId)
      const key = row ? jobMatchKey(row) : serverKeys.current[jobId]
      if (key) items.push({ jobId, key })
    }
    if (!items.length) return
    setBulkRunning(true)
    try {
      await writeJobStates(items, { status })
      setStatusError(null)
      toast({ kind: 'edited', title: 'Marked jobs', item: `${items.length} ${items.length === 1 ? 'job' : 'jobs'}`, detail: jobStatusLabel(status) || 'Mark cleared' })
    } catch (e) {
      setStatusError(`The status was not saved: ${e.message}`)
      return
    } finally {
      setBulkRunning(false)
    }
    setState((prev) => ({ ...prev, jobs: prev.jobs.map((j) => (selectedJobIds.has(j.jobId) ? { ...j, status } : j)) }))
    if (items.some((item) => !storedIds.has(item.jobId))) refreshList()
  }, [state.jobs, serverRows, filteredJobs, selectedJobIds, refreshList, setState, setStatusError, toast])


  return { bulkRunning, handleStatusChange, handleJobUpdated, handleToggleSelect, handleToggleSelectAll, tailorAsk, setTailorAsk, handleBulkTailor, runBulkTailor, handleBulkStatus }
}
