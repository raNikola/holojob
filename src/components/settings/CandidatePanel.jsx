import { useState, useSyncExternalStore } from 'react'
import { Loader2 } from 'lucide-react'
import Part from './MigrationPart'
import ImportedNote from './ImportedNote'
import Button from '../ui/Button'
import { Notify } from '../../context/ToastContext'
import { getCandidateState, previewCandidateImport, runCandidateImport, subscribeCandidate } from '../../modules/candidate/candidateClient'
import { candidateImportVerified, hasLegacyCopy, legacyPair, markCandidateImportVerified } from '../../modules/candidate/legacyBrowserCopy'

const WORDS = { add: 'to add', same: 'already the same', differs: 'differs', none: 'none in this browser' }

/**
 * Settings: the one-time copy of this browser's profile and intelligence to the server (TD-02). They travel as ONE pair: the choice is for the pair, so a newer profile from
 * one browser is never mixed with an older intelligence from another. Order: dry run (counts, nothing written), the choice when they differ (default: keep the server's),
 * confirm, then the server reads both back and says whether they are verified. This browser's copy is then only a read cache (refreshed after every server write).
 */
export default function CandidatePanel() {
  const candidate = useSyncExternalStore(subscribeCandidate, getCandidateState)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const [plan, setPlan] = useState(null)
  const [resolution, setResolution] = useState('server')
  const [done, setDone] = useState(null)
  const verified = candidateImportVerified()

  const guarded = (fn) => async () => {
    setBusy(true)
    setError(null)
    try { await fn() } catch (e) { setError(e.message) } finally { setBusy(false) }
  }
  const handlePreview = guarded(async () => {
    const copy = legacyPair()
    const preview = await previewCandidateImport(copy)
    setPlan({ copy, ...preview })
    setResolution('server')
    setDone(null)
  })
  const handleRun = guarded(async () => {
    const result = await runCandidateImport(plan.copy, plan.previewSha, plan.counts.conflict ? resolution : undefined)
    if (result.verified === true) markCandidateImportVerified()
    setDone(result)
    setPlan(null)
  })

  return (
    <Part title="Your profile and intelligence">
      {candidate.enabled && <ImportedNote imported={candidate.imported} />}
      {!candidate.enabled ? (
        <p className="mb-3 text-sm text-stone-600 dark:text-stone-400">
          The server does not hold these yet, so this browser does. They move when the server&apos;s profile switch is turned on (the deploy steps say how); this panel then copies this browser&apos;s copy.
        </p>
      ) : !hasLegacyCopy() ? (
        <p className="mb-3 text-sm text-stone-600 dark:text-stone-400">The server holds your profile and intelligence. This browser holds no copy of its own, so there is nothing to copy.</p>
      ) : (
        <>
          <p className="mb-3 text-sm text-stone-600 dark:text-stone-400">
            The server holds your profile and intelligence now. Step 1 is a dry run that writes nothing. If this browser&apos;s copy differs, the server keeps its own unless you choose this
            browser&apos;s pair (profile and intelligence together). The server then reads both back and says whether they are verified.{verified ? ' This browser was verified before; its copy follows the server.' : ''}
          </p>
          <div className="flex flex-col gap-3">
            <Button variant="secondary" onClick={handlePreview} disabled={busy}>
              {busy && !plan ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
              1. Dry run
            </Button>
            <Notify when={error} kind="failed" title="Profile migration failed">{error}</Notify>
            {plan && (
              <>
                <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm">
                  <div className="flex justify-between gap-2"><dt className="text-stone-600 dark:text-stone-400">Profile</dt><dd className="font-medium">{WORDS[plan.counts.profile]}</dd></div>
                  <div className="flex justify-between gap-2"><dt className="text-stone-600 dark:text-stone-400">Intelligence</dt><dd className="font-medium">{WORDS[plan.counts.intelligence]}</dd></div>
                </dl>
                {plan.counts.conflict > 0 && (
                  <div className="space-y-1 text-sm">
                    <p>
                      This browser&apos;s copy differs from the server&apos;s.
                      {plan.newer?.profile === 'browser' ? ' This browser\'s profile is the newer one.' : plan.newer?.profile === 'server' ? ' The server\'s profile is the newer one.' : ''}
                    </p>
                    <select aria-label="Which pair to keep" value={resolution} onChange={(e) => setResolution(e.target.value)}>
                      <option value="server">Keep the server&apos;s</option>
                      <option value="browser">Use this browser&apos;s (profile and intelligence together)</option>
                    </select>
                  </div>
                )}
                <Button onClick={handleRun} disabled={busy}>2. I reviewed the dry run: copy to the server</Button>
              </>
            )}
            <Notify when={done} token={done} kind={done?.verified ? 'added' : 'failed'} title={done?.verified ? 'Profile verified on the server' : 'Profile not fully verified'}>
              {done && `${done.written} written, ${done.invalid} invalid.`}
            </Notify>
          </div>
        </>
      )}
    </Part>
  )
}
