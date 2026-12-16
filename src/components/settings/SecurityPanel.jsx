import { useCallback, useEffect, useState } from 'react'
import { Loader2 } from 'lucide-react'
import Card from '../ui/Card'
import Button from '../ui/Button'
import Input from '../ui/Input'
import Alert from '../ui/Alert'
import { changePassword, fetchSessions, passwordChangeMessage, revokeOtherSessions, revokeSession, signOut } from '../../modules/auth/authClient'
import { clearPrivateCaches } from '../../modules/auth/clearCaches'

const EVENT_LABELS = {
  account_created: 'Account created',
  login_ok: 'Signed in',
  login_failed: 'Failed sign-in attempt',
  logout: 'Signed out',
  password_changed: 'Password changed',
  password_reset: 'Password reset on the server',
  sessions_revoked: 'Devices signed out',
}

const when = (iso) => (iso ? new Date(iso).toLocaleString() : '')

/** Settings > Privacy & security > Sign-in and devices: who is signed in, ending other devices, changing the password. Nothing secret is shown or kept here. */
export default function SecurityPanel() {
  const [data, setData] = useState(null)
  const [error, setError] = useState(null)
  const [message, setMessage] = useState(null)
  const [busy, setBusy] = useState(false)
  const [form, setForm] = useState({ current: '', next: '', again: '' })
  const [formError, setFormError] = useState(null)

  const refresh = useCallback(async () => {
    const r = await fetchSessions()
    if (r.ok) { setData(r.data); setError(null) } else setError('The list of devices could not be read.')
  }, [])
  useEffect(() => { refresh() }, [refresh])

  const act = async (fn, done) => {
    setBusy(true)
    setMessage(null)
    const r = await fn()
    setBusy(false)
    if (r.ok) setMessage(done(r))
    else setError('That did not work.')
    await refresh()
  }

  const leave = async () => {
    await signOut()
    clearPrivateCaches()
    window.location.reload()
  }

  const submitPassword = async (event) => {
    event.preventDefault()
    setFormError(null)
    if (form.next !== form.again) { setFormError('The two new passwords differ.'); return }
    setBusy(true)
    const r = await changePassword(form.current, form.next)
    setBusy(false)
    setForm({ current: '', next: '', again: '' })
    if (r.ok) { setMessage('Password changed. Every other device was signed out.'); await refresh() } else setFormError(passwordChangeMessage(r))
  }

  const others = data?.sessions?.filter((s) => !s.current) ?? []

  return (
    <div className="space-y-6">
      <Card title="Sign-in and devices" description="Every browser that is signed in. A device stays signed in until 14 days without use, and never longer than 30 days.">
        {error && <Alert variant="error">{error}</Alert>}
        {message && <Alert variant="success">{message}</Alert>}
        {!data && !error && <Loader2 className="h-5 w-5 animate-spin text-stone-400" aria-label="Loading" />}
        {data && (
          <ul className="mt-2 divide-y divide-stone-200 dark:divide-stone-800">
            {data.sessions.map((s) => (
              <li key={s.id} className="flex items-center justify-between gap-3 py-3 text-sm">
                <div>
                  <p className="font-medium text-stone-900 dark:text-stone-50">{s.device}{s.current && <span className="ml-2 text-xs text-teal-700 dark:text-teal-400">this device</span>}</p>
                  <p className="text-xs text-stone-500">Signed in {when(s.createdAt)} · last used {when(s.lastSeenAt)}</p>
                </div>
                {!s.current && <Button variant="secondary" disabled={busy} onClick={() => act(() => revokeSession(s.id), () => 'That device was signed out.')}>Sign out</Button>}
              </li>
            ))}
          </ul>
        )}
        <div className="mt-4 flex flex-wrap gap-2">
          <Button variant="secondary" disabled={busy || others.length === 0} onClick={() => act(revokeOtherSessions, (r) => `Signed out ${r.data?.ended ?? 0} other device(s).`)}>Sign out all other devices</Button>
          <Button variant="ghost" disabled={busy} onClick={leave}>Sign out of this device</Button>
        </div>
      </Card>

      <Card title="Change password" description="At least 12 characters; a few ordinary words together is fine. Other devices are signed out.">
        <form onSubmit={submitPassword} className="max-w-sm space-y-4">
          {formError && <Alert variant="error">{formError}</Alert>}
          <Input label="Current password" id="pw-current" type="password" autoComplete="current-password" value={form.current} onChange={(e) => setForm({ ...form, current: e.target.value })} required />
          <Input label="New password" id="pw-new" type="password" autoComplete="new-password" value={form.next} onChange={(e) => setForm({ ...form, next: e.target.value })} required />
          <Input label="New password again" id="pw-again" type="password" autoComplete="new-password" value={form.again} onChange={(e) => setForm({ ...form, again: e.target.value })} required />
          <Button type="submit" disabled={busy || !form.current || !form.next || !form.again}>Change password</Button>
        </form>
        <p className="mt-3 text-xs text-stone-500">Forgot it? On the server run <code>podman exec -it holojob node scripts/auth-admin.js reset-password</code>.</p>
      </Card>

      {data?.events?.length > 0 && (
        <Card title="Recent activity">
          <ul className="space-y-1 text-sm text-stone-700 dark:text-stone-300">
            {data.events.map((e, i) => <li key={`${e.at}-${i}`}>{when(e.at)} · {EVENT_LABELS[e.kind] ?? e.kind}</li>)}
          </ul>
        </Card>
      )}
    </div>
  )
}
