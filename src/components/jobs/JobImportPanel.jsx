import { useRef, useState } from 'react'
import { Upload } from 'lucide-react'
import Button from '../ui/Button'
import Card from '../ui/Card'
import { importJobsFromFile } from '../../modules/jobs/jobStorage'
import { onListJobs } from '../../modules/jobs/jobFilters'
import { Notify, useToast } from '../../context/ToastContext'

/** Import jobs from file: a `discovered_jobs.json` or `scored_jobs.json` the owner picks (the same import as before, now an action of the Pipeline tab). */
export default function JobImportPanel({ state, onImport }) {
  const inputRef = useRef(null)
  const [error, setError] = useState(null)
  const [loading, setLoading] = useState(false)
  const { toast } = useToast()

  const handleFile = async (file) => {
    if (!file) return
    setError(null)
    setLoading(true)
    try {
      const text = await file.text()
      const json = JSON.parse(text)
      const next = importJobsFromFile(json, state)
      onImport(next)
      toast({ kind: 'added', title: 'Imported jobs', item: file.name, detail: `${onListJobs(next.jobs).length} jobs in the list` })
    } catch (err) {
      setError(err.message || 'Failed to import jobs file.')
    } finally {
      setLoading(false)
      if (inputRef.current) inputRef.current.value = ''
    }
  }

  return (
    <Card title="Import jobs from file" description="A discovered_jobs.json or scored_jobs.json you have on disk.">
      <div className="space-y-3">
        <Notify when={error} kind="failed" title="Failed to import file">{error}</Notify>
        <input
          ref={inputRef}
          type="file"
          accept=".json,application/json"
          className="hidden"
          onChange={(e) => handleFile(e.target.files?.[0])}
        />
        <Button variant="secondary" onClick={() => inputRef.current?.click()} disabled={loading}>
          <Upload className="h-4 w-4" />
          {loading ? 'Importing…' : 'Import jobs JSON'}
        </Button>
        {state.importedAt && (
          <p className="text-xs text-stone-500">
            Last imported: {new Date(state.importedAt).toLocaleString()} ({onListJobs(state.jobs).length} jobs)
          </p>
        )}
      </div>
    </Card>
  )
}
