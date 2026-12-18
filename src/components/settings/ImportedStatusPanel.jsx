import { useSyncExternalStore } from 'react'
import Part from './MigrationPart'
import { getAiMemoryState, subscribeAiMemory } from '../../modules/ai/aiMemory'
import { getCandidateState, subscribeCandidate } from '../../modules/candidate/candidateClient'

const line = (imported) => (imported
  ? `imported from at least one browser (first ${new Date(imported.first).toLocaleDateString()})`
  : 'no import recorded on the server')

/** Settings: what the server recorded about the one-time browser imports, which have ended. Information only: the server cannot know how many browsers there are. */
export default function ImportedStatusPanel() {
  const candidate = useSyncExternalStore(subscribeCandidate, getCandidateState)
  const memory = useSyncExternalStore(subscribeAiMemory, getAiMemoryState)
  return (
    <Part title="Profile and AI Memory">
      <ul className="space-y-1 text-sm text-stone-600 dark:text-stone-400">
        <li>Profile and intelligence: {line(candidate.imported)}.</li>
        <li>AI Memory: {line(memory.imported)}.</li>
      </ul>
    </Part>
  )
}
