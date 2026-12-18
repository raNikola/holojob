import { createElement, useEffect } from 'react'
import { useToast } from '../context/ToastContext'
import { onAiMemoryNotice } from '../modules/ai/aiMemory'
import { onCandidateNotice, resolveCandidateConflict, retryCandidateWrite } from '../modules/candidate/candidateClient'

const WHAT = { profile: 'profile', intelligence: 'intelligence' }

/**
 * A change of the profile or the intelligence that the server did not take is shown, stays until closed, and offers a manual Retry (never an automatic one: a write is
 * compare-and-set). What was typed stays on screen, in memory only. With the server away the view stays and changes are off. A second browser's newer version is a conflict the
 * owner decides: "Use my text" or "Keep the server's".
 */
export function useCandidateNotices() {
  const { toast, dismiss } = useToast()
  useEffect(() => onAiMemoryNotice(() => toast({ key: 'ai-memory-not-saved', kind: 'warn', title: 'AI Memory was not updated', detail: 'The server did not take what the last AI answer would have added. The answer itself is not affected.' })), [toast])
  useEffect(() => onCandidateNotice((n) => {
    const button = (label, onClick) => createElement('button', { type: 'button', onClick, className: 'mr-3 font-semibold underline underline-offset-2' }, label)
    const what = WHAT[n.domain] ?? 'profile'
    if (n.kind === 'read_only') {
      toast({ key: 'candidate-read-only', kind: 'warn', title: 'The server cannot be reached', detail: 'You see the profile as it was when the server last answered. Changing it is off until the server answers.' })
    } else if (n.kind === 'back') {
      dismiss('candidate-read-only')
    } else if (n.kind === 'conflict') {
      toast({
        key: `candidate-conflict-${n.domain}`, kind: 'failed', title: `Your ${what} was changed elsewhere`,
        detail: 'Another browser saved a different version first. What you typed is kept here, not saved.',
        extra: createElement('span', null,
          button('Use my text', () => { dismiss(`candidate-conflict-${n.domain}`); void resolveCandidateConflict(n.domain, 'mine') }),
          button("Keep the server's", () => { dismiss(`candidate-conflict-${n.domain}`); void resolveCandidateConflict(n.domain, 'server') })),
      })
    } else {
      toast({
        key: `candidate-not-saved-${n.domain}`, kind: 'failed', title: `Your change to the ${what} was not saved`,
        detail: 'The server did not take it. What you typed is kept on screen only; nothing is sent again by itself.',
        extra: button('Retry', () => { dismiss(`candidate-not-saved-${n.domain}`); void retryCandidateWrite(n.domain) }),
      })
    }
  }), [toast, dismiss])
}
