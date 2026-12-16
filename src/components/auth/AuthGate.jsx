import { useCallback, useEffect, useRef, useState } from 'react'
import { Loader2 } from 'lucide-react'
import Alert from '../ui/Alert'
import LoginScreen, { SetupScreen } from './LoginScreen'
import { SESSION_ENDED_EVENT, fetchAuthStatus } from '../../modules/auth/authClient'
import { clearPrivateCaches } from '../../modules/auth/clearCaches'

/**
 * Nothing private is mounted, read or fetched until the server says this browser has a session (docs/plans/auth.md 4.9).
 *   checking -> /api/auth/status (public) -> ready | login | setup | unavailable | offline
 * `prepare` (the app's own first reads) runs only after `ready`; `children` render only after it. A session that ends later (the 401 notice from authFetch.js) unmounts the app,
 * clears the private caches and shows the sign-in again with the place kept (the hash is not touched). After a successful sign-in the page reloads, so the app starts clean.
 */
export default function AuthGate({ children, prepare = null }) {
  const prepareRef = useRef(prepare) // read once: a new function on every render must not start the check again
  const [phase, setPhase] = useState('checking')
  const [notice, setNotice] = useState(null)

  useEffect(() => {
    let alive = true
    fetchAuthStatus().then(async ({ state }) => {
      if (!alive) return
      if (state !== 'ready') return setPhase(state)
      await prepareRef.current?.()
      if (alive) setPhase('app')
      return undefined
    })
    return () => { alive = false }
  }, [])

  useEffect(() => {
    const ended = () => {
      clearPrivateCaches()
      setNotice('Your session ended. Sign in again.')
      setPhase('login')
    }
    window.addEventListener(SESSION_ENDED_EVENT, ended)
    return () => window.removeEventListener(SESSION_ENDED_EVENT, ended)
  }, [])

  const reload = useCallback(() => window.location.reload(), [])

  if (phase === 'app') return children
  if (phase === 'login') return <LoginScreen notice={notice} onSignedIn={reload} />
  if (phase === 'setup') return <SetupScreen />
  if (phase === 'unavailable' || phase === 'offline') {
    return (
      <main className="flex min-h-screen items-center justify-center p-4">
        <div className="w-full max-w-sm">
          <Alert variant="error" title={phase === 'offline' ? 'The server could not be reached' : 'The account store is not available'}>
            {phase === 'offline' ? 'Check that Holojob is running, then reload.' : 'The server database needs to be migrated, then reload.'}
          </Alert>
        </div>
      </main>
    )
  }
  return <main className="flex min-h-screen items-center justify-center"><Loader2 className="h-6 w-6 animate-spin text-stone-400" aria-label="Loading" /></main>
}
