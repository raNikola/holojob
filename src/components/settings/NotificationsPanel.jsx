import { useCallback, useEffect, useRef, useState } from 'react'
import { Loader2 } from 'lucide-react'
import Card from '../ui/Card'
import Button from '../ui/Button'
import Alert from '../ui/Alert'
import Modal from '../ui/Modal'
import JobFilters from '../jobs/JobFilters'
import SettingsLink from './SettingsLink'
import { ScheduleForm } from './ScheduledRunsPanel'
import { Notify } from '../../context/ToastContext'
import { DEFAULT_FILTERS } from '../../modules/jobs/jobStorage'
import { CLEAR_ALL_FILTERS } from '../../modules/jobs/jobFilters'
import { pickFilters } from '../../modules/jobs/listFilters'
import { blankSchedule, formatInZone } from '../../modules/schedule/scheduleDraft'
import { DEFAULT_ZONE, summarizeRecurrence, validateSchedule } from '../../modules/schedule/recurrence'
import { CHANNELS, CHANNEL_LABELS, FIELD_LABELS, MAX_NAME, asSchedule, contentFields, notificationErrors, readDeliveries, readNotificationsAnswer } from '../../modules/notifications/model'
import { clearHandedOver, fetchFacets, fetchNotifications, handedOverQuery, previewMatches, saveNotifications, sendTest } from '../../modules/notifications/client'

const INPUT = 'rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm dark:border-stone-700 dark:bg-stone-950 dark:text-stone-50'
const LABEL = 'block text-sm font-medium text-stone-800 dark:text-stone-200'
const HINT = 'mt-1 text-xs text-stone-500 dark:text-stone-400'
const ERROR = 'mt-1 text-xs text-red-700 dark:text-red-300'
const VIEWS = [['all', 'All active'], ['recommended', 'Recommended'], ['high', 'Match high'], ['main', 'Match middle'], ['unclear', 'Unclear'], ['low', 'Match low']]
const OUTCOMES = { sent: 'Sent', failed: 'Failed', nothing_new: 'Not sent: nothing new' }
const KINDS = { notification: 'Notification', run_event: 'Run event', follow_up: 'Follow-up due', test: 'Test' }

const UNREADABLE = 'The notification settings could not be read: the server answered in an unexpected shape.'
/** The words of a stored code; the code itself when it is not known. */
const wordsOf = (words, code, fallback) => (Object.hasOwn(words, code) ? words[code] : code ?? fallback)

/** One line of "last deliveries". */
function deliveryLine(delivery, notifications) {
  const when = delivery.at ? formatInZone(Date.parse(delivery.at), DEFAULT_ZONE) : 'Time unknown'
  const what = notifications.find((n) => n.id === delivery.id)?.name ?? wordsOf(KINDS, delivery.kind, 'Message')
  return `${when} · ${what} · ${wordsOf(OUTCOMES, delivery.outcome, 'Outcome unknown')}${delivery.reason ? ` (${delivery.reason})` : ''}`
}

const timingOf = (schedule) => ({ startDate: schedule.startDate, time: schedule.time, zone: schedule.zone, repeat: schedule.repeat, ends: schedule.ends })

export function blankNotification(query = null) {
  return {
    id: '', name: '', enabled: true, onlyNew: true, channels: ['telegram'], when: { type: 'run' },
    content: { newMatches: true, totalMatches: true, waiting: true },
    query: query ?? { mode: 'active', filters: pickFilters(DEFAULT_FILTERS), recent: false },
  }
}

/** True once the element has been on screen. Settings keeps every category mounted and hides the others: a hidden one must not ask for counts. */
function useSeen() {
  const ref = useRef(null)
  const [seen, setSeen] = useState(() => typeof IntersectionObserver === 'undefined')
  useEffect(() => {
    if (seen || !ref.current) return undefined
    const observer = new IntersectionObserver((entries) => { if (entries.some((e) => e.isIntersecting)) setSeen(true) })
    observer.observe(ref.current)
    return () => observer.disconnect()
  }, [seen])
  return [ref, seen]
}

/** "Matches now: N" for a filter, asked again a moment after it changes. */
function MatchesNow({ query }) {
  const key = JSON.stringify(query)
  const [answer, setAnswer] = useState({ key: null })
  const [ref, seen] = useSeen()
  useEffect(() => {
    if (!seen) return undefined
    let gone = false
    const timer = setTimeout(() => {
      previewMatches(JSON.parse(key)).then((r) => {
        if (!gone) setAnswer({ key, ...(r.ok && Number.isInteger(r.data?.total) ? r.data : { error: r.data?.error || 'no usable answer' }) })
      })
    }, 400)
    return () => { gone = true; clearTimeout(timer) }
  }, [key, seen])
  if (answer.key !== key) return <span ref={ref} className="text-stone-500">Matches now: …</span>
  if (answer.error) return <span className="text-red-700 dark:text-red-300">Matches now: not available ({answer.error})</span>
  return <span>Matches now: {answer.total}{Number.isInteger(answer.waiting) ? ` · Waiting for scoring: ${answer.waiting}` : ''}</span>
}

function QueryForm({ query, onChange }) {
  const [facets, setFacets] = useState(null)
  useEffect(() => {
    let gone = false
    fetchFacets(query.mode).then((r) => { if (!gone && r.ok) setFacets(r.data.counts?.facets ?? null) })
    return () => { gone = true }
  }, [query.mode])
  const filters = { ...DEFAULT_FILTERS, ...query.filters }
  const patch = (change) => onChange({ ...query, filters: pickFilters({ ...filters, ...change }) })
  return (
    <fieldset className="space-y-2">
      <legend className={LABEL}>Jobs filter</legend>
      <div className="flex flex-wrap items-center gap-4 text-sm">
        <label className="flex items-center gap-2">List
          <select className={INPUT} value={query.mode} onChange={(e) => onChange({ ...query, mode: e.target.value, recent: false })}>
            <option value="active">Active</option>
            <option value="all">History</option>
          </select>
        </label>
        {query.mode === 'active' ? (
          <label className="flex items-center gap-2">View
            <select className={INPUT} value={filters.fitView ?? 'all'} onChange={(e) => patch({ fitView: e.target.value })}>
              {VIEWS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
            </select>
          </label>
        ) : (
          <label className="flex items-center gap-2"><input type="checkbox" checked={query.recent} onChange={(e) => onChange({ ...query, recent: e.target.checked })} />Seen recently only</label>
        )}
      </div>
      <JobFilters
        filters={filters} sites={facets?.sites ?? []} providers={facets?.providers ?? []} jobs={[]} facets={facets} activeList={query.mode === 'active'}
        onChange={patch} clear={{ enabled: true, onClear: () => patch(CLEAR_ALL_FILTERS) }}
      />
    </fieldset>
  )
}

/** The dialog of one notification. */
export function NotificationForm({ draft, onChange, errors = {} }) {
  const set = (change) => onChange({ ...draft, ...change })
  const timed = draft.when.type === 'schedule'
  const schedule = timed ? { ...blankSchedule(), ...asSchedule(draft.when, { id: draft.id }), name: '' } : null
  return (
    <div className="space-y-4">
      <div>
        <label htmlFor="notify-name" className={LABEL}>Name</label>
        <input id="notify-name" className={`${INPUT} w-full max-w-sm`} value={draft.name} maxLength={MAX_NAME} onChange={(e) => set({ name: e.target.value })} />
        <p className={HINT}>The name is written in the message, so keep anything private out of it.</p>
        {errors.name && <p className={ERROR}>{errors.name}</p>}
      </div>

      <fieldset>
        <legend className={LABEL}>Send to</legend>
        {CHANNELS.map((channel) => (
          <label key={channel} className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={draft.channels.includes(channel)} onChange={(e) => set({ channels: e.target.checked ? [...draft.channels, channel] : draft.channels.filter((c) => c !== channel) })} />
            {CHANNEL_LABELS[channel]}
          </label>
        ))}
        {errors.channels && <p className={ERROR}>{errors.channels}</p>}
      </fieldset>

      <fieldset className="space-y-2">
        <legend className={LABEL}>When</legend>
        <label className="flex items-center gap-2 text-sm"><input type="radio" name="notify-when" checked={!timed} onChange={() => set({ when: { type: 'run' } })} />When a run finishes</label>
        <label className="flex items-center gap-2 text-sm"><input type="radio" name="notify-when" checked={timed} onChange={() => set({ when: { type: 'schedule', ...timingOf(blankSchedule()) } })} />On a schedule</label>
        {timed && <ScheduleForm timingOnly draft={schedule} onChange={(value) => set({ when: { type: 'schedule', ...timingOf(value) } })} errors={validateSchedule(asSchedule(draft.when)).errors} />}
      </fieldset>

      <fieldset>
        <legend className={LABEL}>What the message says (numbers only)</legend>
        {contentFields(draft.when).map((field) => (
          <label key={field} className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={draft.content[field] === true} onChange={(e) => set({ content: { ...draft.content, [field]: e.target.checked } })} />
            {FIELD_LABELS[field]}
          </label>
        ))}
        <p className={HINT}>Waiting for scoring counts the matching ads that are "Not matched yet" (Active list only). New matches are those not in the last message that arrived; a changed filter starts over.</p>
        {errors.content && <p className={ERROR}>{errors.content}</p>}
      </fieldset>

      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={draft.onlyNew} onChange={(e) => set({ onlyNew: e.target.checked })} />Only send when there are new matches</label>

      <QueryForm query={draft.query} onChange={(query) => set({ query })} />
      {errors.query && <p className={ERROR}>{errors.query}</p>}
      <p className="text-sm" aria-live="polite"><MatchesNow query={draft.query} /></p>
    </div>
  )
}

function whenWords(when) {
  if (when.type === 'run') return 'When a run finishes'
  const schedule = asSchedule(when)
  return validateSchedule(schedule).ok ? summarizeRecurrence(schedule, { full: true }) : 'On a schedule (not complete)'
}

export default function NotificationsPanel() {
  const [server, setServer] = useState(null)
  const [draft, setDraft] = useState(null) // { notifications, fixed }
  const [editor, setEditor] = useState(() => (handedOverQuery() ? { index: -1, value: blankNotification(handedOverQuery()) } : null))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const [message, setMessage] = useState(null)

  const apply = useCallback((data) => {
    const read = readNotificationsAnswer(data)
    if (!read) {
      setError(UNREADABLE)
      return
    }
    setServer(read)
    setDraft({ notifications: read.notifications, fixed: read.fixed })
    setError(null)
  }, [])

  useEffect(() => {
    clearHandedOver()
    let gone = false
    fetchNotifications().then((r) => {
      if (gone) return
      if (r.ok) apply(r.data)
      else setError(r.data.error || 'Pipeline API offline: notifications cannot be read or changed.')
    })
    return () => { gone = true }
  }, [apply])

  const persist = async (next) => {
    setBusy(true)
    setMessage(null)
    const r = await saveNotifications(next)
    setBusy(false)
    if (!r.ok) {
      setError(r.data.errors ? `Not saved: ${r.data.errors.flatMap((e) => Object.values(e.errors)).join(' ')}` : r.data.error || 'Not saved.')
      return false
    }
    apply(r.data)
    setMessage('Saved.')
    return true
  }

  const test = async (channel) => {
    setBusy(true)
    const r = await sendTest(channel)
    setBusy(false)
    if (!r.ok) {
      setError(r.data.error || 'The test could not be sent.')
      return
    }
    setServer((old) => ({ ...old, deliveries: readDeliveries(r.data.deliveries) }))
    setError(null)
  }

  // Every change is saved at once: there is no second Save to forget.
  const change = (patch) => persist({ ...draft, ...patch })
  const commit = async () => {
    const list = editor.index < 0 ? [...draft.notifications, editor.value] : draft.notifications.map((n, i) => (i === editor.index ? editor.value : n))
    if (await change({ notifications: list })) setEditor(null)
  }
  const errors = editor ? notificationErrors(editor.value) : {}
  const due = draft?.fixed.followUpDue

  return (
    <Card title="Notifications" description="Messages with numbers only: no job titles, companies, applications, notes or contacts are ever sent.">
      {!server && !error && <p className="text-sm text-stone-500"><Loader2 className="mr-1 inline h-4 w-4 animate-spin" />Loading…</p>}
      {error && <Alert variant="error">{error}</Alert>}
      {server && (
        <div className="space-y-4">
          {!server.ready.telegram && (
            <Alert variant="info">Telegram is not set up yet: enter the bot token and chat id in <SettingsLink section="secrets">Secrets</SettingsLink>.</Alert>
          )}
          {draft.notifications.length === 0 ? (
            <p className="text-sm text-stone-600 dark:text-stone-400">No notifications yet.</p>
          ) : (
            <ul className="divide-y divide-stone-200 dark:divide-stone-800">
              {draft.notifications.map((n, index) => (
                <li key={n.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium">{n.name}</p>
                    <p className={HINT}>{whenWords(n.when)} · {n.channels.map((c) => CHANNEL_LABELS[c]).join(', ')}</p>
                    <p className={HINT}><MatchesNow query={n.query} /></p>
                  </div>
                  <div className="flex items-center gap-2">
                    <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={n.enabled} disabled={busy} onChange={(e) => change({ notifications: draft.notifications.map((x, i) => (i === index ? { ...x, enabled: e.target.checked } : x)) })} />Enabled</label>
                    <Button variant="secondary" disabled={busy} onClick={() => setEditor({ index, value: n })}>Edit</Button>
                    <Button variant="ghost" disabled={busy} onClick={() => { if (window.confirm(`Remove the notification "${n.name}"?`)) change({ notifications: draft.notifications.filter((_, i) => i !== index) }) }}>Remove</Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
          <Button variant="secondary" disabled={busy} onClick={() => setEditor({ index: -1, value: blankNotification() })}>Add notification</Button>

          <fieldset className="space-y-2 border-t border-stone-200 pt-3 dark:border-stone-800">
            <legend className={LABEL}>Other messages (Telegram)</legend>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={draft.fixed.runEvents.enabled} disabled={busy} onChange={(e) => change({ fixed: { ...draft.fixed, runEvents: { enabled: e.target.checked } } })} />Pipeline run events (status, duration and cost of every run, skipped ones included)</label>
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <label className="flex items-center gap-2"><input type="checkbox" checked={due.enabled} disabled={busy} onChange={(e) => change({ fixed: { ...draft.fixed, followUpDue: { ...due, enabled: e.target.checked } } })} />Follow-up due (the number of due tasks, daily)</label>
              <input type="time" step={900} aria-label="Follow-up message time" className={INPUT} value={due.time} disabled={busy} onChange={(e) => change({ fixed: { ...draft.fixed, followUpDue: { ...due, time: e.target.value } } })} />
              <span className={HINT}>{due.zone || DEFAULT_ZONE}</span>
            </div>
          </fieldset>

          {CHANNELS.map((channel) => (
            <div key={channel} className="space-y-2 border-t border-stone-200 pt-3 dark:border-stone-800">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className={LABEL}>{CHANNEL_LABELS[channel]}: last deliveries</p>
                <Button variant="secondary" disabled={busy || !server.ready[channel]} onClick={() => test(channel)}>Send test</Button>
              </div>
              {(server.deliveries[channel] ?? []).length === 0 ? <p className={HINT}>Nothing sent yet.</p> : (
                <ul className="space-y-1 text-xs text-stone-600 dark:text-stone-400">
                  {server.deliveries[channel].slice(0, 8).map((d, i) => <li key={`${d.at}-${i}`}>{deliveryLine(d, draft.notifications)}</li>)}
                </ul>
              )}
            </div>
          ))}
        </div>
      )}

      {editor && (
        <Modal labelledBy="notify-dialog-title" onClose={() => setEditor(null)} closeLabel="Cancel" className="max-h-[90vh] overflow-y-auto rounded-xl border border-stone-200 bg-white p-5 shadow-xl dark:border-stone-700 dark:bg-stone-900 sm:max-w-3xl">
          <h4 id="notify-dialog-title" className="mb-4 font-display text-lg font-semibold">{editor.index < 0 ? 'Add notification' : 'Edit notification'}</h4>
          <NotificationForm draft={editor.value} onChange={(value) => setEditor({ ...editor, value })} errors={errors} />
          <div className="mt-5 flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setEditor(null)}>Cancel</Button>
            <Button onClick={commit} disabled={busy || !server || Object.keys(errors).length > 0}>{editor.index < 0 ? 'Add' : 'Save'}</Button>
          </div>
        </Modal>
      )}
      <Notify when={message} token={message} kind="activated" title="Saved notifications">{message}</Notify>
    </Card>
  )
}
