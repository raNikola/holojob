import { useState } from 'react'
import { Download, MoreHorizontal, Plus, RefreshCw } from 'lucide-react'
import Button from '../ui/Button'
import { EXPORT_NOTE } from '../../modules/jobs/jobListView'
import { downloadJobsCsv, downloadJobsJson } from '../../modules/jobs/jobExport'

/** The Jobs tab's header buttons: Add job, Refresh (the one explicit way to read the list again) and Export (the saved rows, as before). Split out of JobDiscoveryScreen.jsx (owner brief 2026-12-09). */
export default function JobsHeaderActions({ hasJobs, listed, meta, onAdd, onRefresh, refreshing }) {
  const [exportOpen, setExportOpen] = useState(false)

  const handleExportJson = () => {
    downloadJobsJson({ meta, jobs: listed, exportedAt: new Date().toISOString() })
    setExportOpen(false)
  }

  const handleExportCsv = () => {
    downloadJobsCsv(listed)
    setExportOpen(false)
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button variant="secondary" className="!min-h-0 !py-1.5" onClick={onAdd}>
        <Plus className="h-4 w-4" />
        Add job
      </Button>
      {onRefresh && (
        <Button variant="secondary" className="!min-h-0 !py-1.5" onClick={onRefresh} disabled={refreshing} title="Reads the list from the server again">
          <RefreshCw className={`h-4 w-4 ${refreshing ? 'animate-spin' : ''}`} />
          Refresh
        </Button>
      )}
      {hasJobs && (
        <div className="relative">
          <Button variant="secondary" className="!min-h-0 !py-1.5" title={EXPORT_NOTE} onClick={() => setExportOpen(!exportOpen)}>
            <MoreHorizontal className="h-4 w-4" />
            Export
          </Button>
          {exportOpen && (
            <div className="absolute right-0 z-30 mt-1 w-40 rounded-lg border border-stone-200 bg-white py-1 shadow-lg dark:border-stone-700 dark:bg-stone-900">
              <button type="button" onClick={handleExportJson} className="flex w-full items-center gap-2 px-3 py-2 text-sm hover:bg-stone-50 dark:hover:bg-stone-800">
                <Download className="h-4 w-4" /> JSON, saved rows
              </button>
              <button type="button" onClick={handleExportCsv} className="flex w-full items-center gap-2 px-3 py-2 text-sm hover:bg-stone-50 dark:hover:bg-stone-800">
                <Download className="h-4 w-4" /> CSV, saved rows
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
