import { useEffect, useState, useSyncExternalStore } from 'react'
import Alert from '../ui/Alert'
import Button from '../ui/Button'
import { aiMemoryBlock, getAiMemoryState, hydrateAiMemory, subscribeAiMemory } from '../../modules/ai/aiMemory'
import { candidateBlock, getCandidateState, hydrateCandidate, subscribeCandidate } from '../../modules/candidate/candidateClient'

const TEXT = {
  unreachable: {
    title: 'The server cannot be reached',
    body: 'Your profile lives on the server and this browser keeps no copy, so it is not shown and cannot be changed until the server answers. Nothing was lost.',
  },
  not_enabled: {
    title: 'Your profile is not stored on the server yet',
    body: 'This version keeps the profile only on the server, and that store is not switched on. The owner runs scripts/candidate_cutover.py --confirm once; until then nothing is shown or saved here.',
  },
}

const MEMORY_NOT_ENABLED = {
  title: 'AI Memory is not stored on the server yet',
  body: 'This version keeps AI Memory only on the server, and that store is not switched on. The owner runs scripts/ai_memory_cutover.py --confirm once; until then the app stays closed here.',
}

const readAgain = () => Promise.all([hydrateCandidate(), hydrateAiMemory()])

/** Shows the app only when the profile can be read: an empty page in place of a profile the server could not give would send the owner to onboarding. */
export default function CandidateGate({ children }) {
  useSyncExternalStore(subscribeCandidate, getCandidateState)
  const [busy, setBusy] = useState(false)
  useSyncExternalStore(subscribeAiMemory, getAiMemoryState)
  const profileBlock = candidateBlock()
  const block = profileBlock ?? aiMemoryBlock()
  useEffect(() => { // the revisions poll lives below this gate, so the gate asks again itself
    if (!block) return undefined
    const timer = setInterval(() => { void readAgain() }, 10000)
    return () => clearInterval(timer)
  }, [block])
  if (!block) return children
  const text = !profileBlock && block === 'not_enabled' ? MEMORY_NOT_ENABLED : TEXT[block]
  return (
    <div className="flex min-h-screen items-center justify-center bg-[var(--color-surface)] px-4">
      <div className="w-full max-w-md space-y-4">
        <Alert variant="error" title={text.title}>{text.body}</Alert>
        <Button
          className="w-full justify-center"
          disabled={busy}
          onClick={async () => { setBusy(true); try { await readAgain() } finally { setBusy(false) } }}
        >
          Try again
        </Button>
      </div>
    </div>
  )
}
