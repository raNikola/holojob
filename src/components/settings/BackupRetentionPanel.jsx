import { useEffect, useState } from 'react'
import Card from '../ui/Card'
import Button from '../ui/Button'
import Input from '../ui/Input'
import Alert from '../ui/Alert'
import { applyRetention, fetchRetention, saveKeep } from '../../modules/backup/retentionClient'

const size = (bytes) => (bytes < 1_000_000 ? `${Math.ceil(bytes / 1000)} kB` : `${(bytes / 1_000_000).toFixed(1)} MB`)

/** Settings > Data & backups > Old backups: keep the newest N of each kind. Nothing is removed until the listed entries are confirmed. */
export default function BackupRetentionPanel() {
  const [plan, setPlan] = useState(null)
  const [keep, setKeep] = useState('')
  const [error, setError] = useState(null)
  const [message, setMessage] = useState(null)
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)

  const show = (next) => {
    setPlan(next)
    setKeep(String(next.keep))
    setConfirming(false)
  }

  useEffect(() => {
    fetchRetention().then(show).catch((e) => setError(e.message))
  }, [])

  const run = async (work) => {
    setBusy(true)
    setError(null)
    setMessage(null)
    try {
      await work()
    } catch (e) {
      setError(e.message)
      if (e.code === 'stale') await fetchRetention().then(show).catch(() => {})
    } finally {
      setBusy(false)
    }
  }

  const save = () => run(async () => show(await saveKeep(Number(keep))))
  const remove = () => run(async () => {
    const out = await applyRetention(plan.previewSha)
    show(out.plan)
    setMessage(`Removed ${out.removed.length} ${out.removed.length === 1 ? 'backup' : 'backups'}.`)
  })

  return (
    <Card title="Old backups">
      <p className="text-sm text-stone-600 dark:text-stone-400">
        Backups made when you asked for something (an import, an export, a repair, a reset) stay on the server until you remove them. Choose how many
        of each kind to keep. Database snapshots and the automatic versions are not listed: they keep only their last few by themselves.
      </p>
      <div className="mt-3 flex flex-wrap items-end gap-2">
        <Input label="Keep the newest of each kind" type="number" min={1} max={100} value={keep} onChange={(e) => setKeep(e.target.value)} />
        <Button variant="secondary" onClick={save} disabled={busy || !plan || keep === String(plan.keep)}>Save</Button>
      </div>
      {error && <div className="mt-3"><Alert variant="error">{error}</Alert></div>}
      {message && <p className="mt-3 text-sm text-teal-700 dark:text-teal-300">{message}</p>}
      {plan && plan.kinds.length === 0 && <p className="mt-3 text-sm text-stone-600 dark:text-stone-400">There are no such backups.</p>}
      {plan && plan.kinds.map((kind) => (
        <div key={kind.id} className="mt-3 text-sm">
          <p className="font-medium text-stone-800 dark:text-stone-200">{kind.label}: {kind.total} on the server, {kind.remove.length} to remove</p>
          <ul className="mt-1 text-xs text-stone-500 dark:text-stone-400">
            {kind.remove.map((item) => <li key={item.path} className="break-all">{item.path} ({size(item.bytes)})</li>)}
          </ul>
        </div>
      ))}
      {plan && plan.removeCount > 0 && (
        <div className="mt-4 flex flex-wrap items-center gap-2">
          {confirming ? (
            <>
              <Button variant="danger" onClick={remove} disabled={busy}>Yes, delete these {plan.removeCount} ({size(plan.removeBytes)})</Button>
              <Button variant="secondary" onClick={() => setConfirming(false)} disabled={busy}>Cancel</Button>
            </>
          ) : (
            <Button variant="secondary" onClick={() => setConfirming(true)} disabled={busy}>Delete the listed backups</Button>
          )}
        </div>
      )}
    </Card>
  )
}
