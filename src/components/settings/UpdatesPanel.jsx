import { useCallback, useEffect, useState } from 'react'
import { Loader2, RefreshCw } from 'lucide-react'
import Card from '../ui/Card'
import Button from '../ui/Button'
import { Notify, useToast } from '../../context/ToastContext'
import {
  checkUpdatesNow, fetchUpdates, markUpdatesSeen, saveUpdateSettings, updateToast,
} from '../../modules/updates/updatesClient'

const FIELD = 'w-20 rounded-lg border border-stone-300 bg-white px-2 py-1 text-sm dark:border-stone-700 dark:bg-stone-900'

const when = (iso) => (iso ? new Date(iso).toLocaleString() : 'never')

/** Settings > System > Updates: pinned versus latest published, for direct dependencies only. Read-only; updating is the owner's rebuild. */
export default function UpdatesPanel() {
  const { toast } = useToast()
  const [state, setState] = useState(null)
  const [days, setDays] = useState('3')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const [message, setMessage] = useState(null)

  const apply = useCallback((data) => {
    setState(data)
    setDays(String(data.settings.intervalDays))
  }, [])

  useEffect(() => {
    let cancelled = false
    fetchUpdates().then(({ ok, data }) => {
      if (cancelled) return
      if (ok) apply(data)
      else setError(data?.error || 'Pipeline API offline: update checks cannot be read.')
    })
    return () => { cancelled = true }
  }, [apply])

  const handleCheck = async () => {
    setBusy(true)
    setError(null)
    setMessage(null)
    const { ok, data } = await checkUpdatesNow()
    setBusy(false)
    if (ok) {
      apply(data)
      setMessage(data.newerCount > 0 ? `${data.newerCount} newer${(data.items ?? []).some((one) => one.major) ? ' (some are major versions: they may need code changes)' : ''}.` : 'Everything is up to date.')
      const opts = updateToast(data)
      if (opts) { toast(opts); markUpdatesSeen() }
    } else {
      if (data?.settings) apply(data)
      setError(data?.error || 'The check failed; nothing was changed.')
    }
  }

  const save = async (settings) => {
    setError(null)
    const { ok, data } = await saveUpdateSettings(settings)
    if (ok) apply(data)
    else setError(data?.error || 'Not saved.')
  }

  const items = state?.items ?? []
  return (
    <Card title="Updates" description="Compares the pinned version of each direct dependency with the latest published one. Information only: nothing is edited or installed; updating is your rebuild.">
      {!state && !error && <p className="text-sm text-stone-500"><Loader2 className="mr-1 inline h-4 w-4 animate-spin" />Loading…</p>}
      {state && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-3">
            <Button variant="secondary" onClick={handleCheck} disabled={busy || state.checking}>
              {busy || state.checking ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
              Check now
            </Button>
            <span className="text-xs text-stone-500 dark:text-stone-400">Last check: {when(state.checkedAt)}</span>
          </div>
          <div className="flex flex-wrap items-center gap-3 text-sm text-stone-700 dark:text-stone-300">
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={state.settings.enabled}
                onChange={(e) => save({ enabled: e.target.checked })}
                className="rounded border-stone-300 text-teal-600 focus:ring-teal-500"
              />
              Check automatically every
            </label>
            <input
              aria-label="Days between automatic checks"
              inputMode="numeric"
              className={FIELD}
              value={days}
              disabled={!state.settings.enabled}
              onChange={(e) => setDays(e.target.value)}
              onBlur={() => { if (Number(days) !== state.settings.intervalDays) save({ intervalDays: Number(days) }) }}
            />
            <span>days (1 to 90; never more than once a day)</span>
          </div>
          {items.length === 0 ? (
            <p className="text-sm text-stone-500 dark:text-stone-400">No result yet. Use Check now.</p>
          ) : (
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs uppercase text-stone-500">
                  <th className="py-1 pr-3 font-medium">Package</th>
                  <th className="py-1 pr-3 font-medium">Pinned</th>
                  <th className="py-1 pr-3 font-medium">Latest</th>
                  <th className="py-1 font-medium" />
                </tr>
              </thead>
              <tbody>
                {items.map((item) => (
                  <tr key={`${item.ecosystem}:${item.name}`} className="border-t border-stone-100 align-top dark:border-stone-800">
                    <td className="py-1 pr-3">
                      {item.name}
                      <span className="ml-2 text-xs text-stone-500">{item.ecosystem === 'npm' ? 'npm' : 'Python'}</span>
                      {item.note && <p className="text-xs text-stone-500 dark:text-stone-400">{item.note}</p>}
                    </td>
                    <td className="py-1 pr-3 font-mono text-xs">{item.pinned}</td>
                    <td className="py-1 pr-3 font-mono text-xs">{item.latest}</td>
                    <td className="py-1 text-xs font-medium text-amber-700 dark:text-amber-300">{item.newer ? (item.major ? 'Newer, major' : 'Newer') : ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <p className="text-xs text-stone-500 dark:text-stone-400">
            Checked: Python packages the code imports itself plus pytest and pytest-xdist, <code>jobdrop</code>, and the npm
            <code> dependencies</code> (pinned as in package-lock.json). Transitive pins are not checked. Only package names are sent, to pypi.org and registry.npmjs.org.
          </p>
        </div>
      )}
      <Notify when={message} token={message} kind="activated" title="Updates">{message}</Notify>
      <Notify when={error} kind="failed" title="Updates">{error}</Notify>
    </Card>
  )
}
