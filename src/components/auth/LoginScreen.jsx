import { useState } from 'react'
import { Loader2 } from 'lucide-react'
import Card from '../ui/Card'
import Button from '../ui/Button'
import Input from '../ui/Input'
import Alert from '../ui/Alert'
import { loginMessage, signIn } from '../../modules/auth/authClient'

export const SETUP_COMMAND = 'podman exec -it holojob node scripts/auth-admin.js create-account'

function Shell({ children }) {
  return (
    <main className="flex min-h-screen items-center justify-center bg-[var(--color-surface)] p-4">
      <div className="w-full max-w-sm">{children}</div>
    </main>
  )
}

/** Shown while no account exists: the app stays locked and says how the owner makes the first one. */
export function SetupScreen() {
  return (
    <Shell>
      <Card title="No account yet" description="Holojob is locked until its owner creates the account on the server.">
        <p className="text-sm text-stone-600 dark:text-stone-300">Run this on the server, then reload this page:</p>
        <pre className="mt-2 overflow-x-auto rounded-lg bg-stone-100 p-3 text-xs text-stone-800 dark:bg-stone-800 dark:text-stone-100">{SETUP_COMMAND}</pre>
      </Card>
    </Shell>
  )
}

/** The only screen an unauthenticated browser gets. `notice` is a fixed text such as "Your session ended". `onSignedIn` runs after the server accepted the sign-in. */
export default function LoginScreen({ notice = null, onSignedIn }) {
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)

  const submit = async (event) => {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    setError(null)
    const result = await signIn(username, password)
    setPassword('') // never kept in the page after the attempt
    setBusy(false)
    if (result.ok) onSignedIn()
    else setError(loginMessage(result))
  }

  return (
    <Shell>
      <Card title="Sign in to Holojob">
        <form onSubmit={submit} className="space-y-4">
          {notice && <Alert variant="info">{notice}</Alert>}
          {error && <Alert variant="error">{error}</Alert>}
          <Input label="Username" id="login-username" autoComplete="username" autoFocus value={username} onChange={(e) => setUsername(e.target.value)} required />
          <Input label="Password" id="login-password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
          <Button type="submit" disabled={busy || !username || !password} className="w-full">
            {busy && <Loader2 className="h-4 w-4 animate-spin" />}
            Sign in
          </Button>
        </form>
      </Card>
    </Shell>
  )
}
