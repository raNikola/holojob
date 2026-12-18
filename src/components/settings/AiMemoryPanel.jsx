import { useState, useSyncExternalStore } from 'react'
import { Loader2 } from 'lucide-react'
import Part from './MigrationPart'
import ImportedNote from './ImportedNote'
import Button from '../ui/Button'
import { Notify } from '../../context/ToastContext'
import { aiMemoryImportVerified, getAiMemoryState, legacyAiMemory, previewAiMemoryImport, runAiMemoryImport, subscribeAiMemory } from '../../modules/ai/aiMemory'

/**
 * Settings: the one-time copy of this browser's AI Memory to the server. The import only adds: the server's items stay and this browser's new ones are appended.
 * Order: dry run (counts, nothing written), confirm, then the server says whether it holds everything this browser had.
 */
export default function AiMemoryPanel() {
  const memory = useSyncExternalStore(subscribeAiMemory, getAiMemoryState)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const [plan, setPlan] = useState(null)
  const [done, setDone] = useState(null)

  const guarded = (fn) => async () => {
    setBusy(true)
    setError(null)
    try { await fn() } catch (e) { setError(e.message) } finally { setBusy(false) }
  }
  const handlePreview = guarded(async () => {
    const copy = legacyAiMemory()
    const preview = await previewAiMemoryImport(copy)
    setPlan({ copy, ...preview })
    setDone(null)
  })
  const handleRun = guarded(async () => {
    setDone(await runAiMemoryImport(plan.copy, plan.previewSha))
    setPlan(null)
  })

  return (
    <Part title="AI Memory">
      {!memory.enabled ? (
        <p className="text-sm text-stone-600 dark:text-stone-400">The server does not hold AI Memory yet, so this browser does. It moves when the server&apos;s switch is turned on (the deploy steps say how).</p>
      ) : (
        <>
          <ImportedNote imported={memory.imported} />
          {legacyAiMemory() === null ? (
            <p className="text-sm text-stone-600 dark:text-stone-400">This browser holds no AI Memory of its own, so there is nothing to copy.</p>
          ) : (
            <div className="flex flex-col gap-3">
              <p className="text-sm text-stone-600 dark:text-stone-400">
                Step 1 is a dry run that writes nothing. The copy only adds: what the server holds stays.{aiMemoryImportVerified() ? ' This browser was verified before; its copy follows the server.' : ''}
              </p>
              <Button variant="secondary" onClick={handlePreview} disabled={busy}>
                {busy && !plan ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                1. Dry run
              </Button>
              <Notify when={error} kind="failed" title="AI Memory migration failed">{error}</Notify>
              {plan && (
                <>
                  <p className="text-sm">{plan.counts.browser} items in this browser, {plan.counts.add} to add, {plan.counts.server} on the server.</p>
                  <Button onClick={handleRun} disabled={busy}>2. I reviewed the dry run: copy to the server</Button>
                </>
              )}
              <Notify when={done} token={done} kind={done?.verified ? 'added' : 'failed'} title={done?.verified ? 'AI Memory verified on the server' : 'AI Memory not fully verified'}>
                {done && `${done.written} items added.`}
              </Notify>
            </div>
          )}
        </>
      )}
    </Part>
  )
}
