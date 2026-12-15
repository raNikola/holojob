import { useEffect, useMemo, useState } from 'react'
import { ArrowRightLeft, Bell } from 'lucide-react'
import Alert from '../ui/Alert'
import { addEvent, moveApplication } from '../../modules/applications/applicationsClient'
import { boardFootnote, buildBoard, dropDecision } from '../../modules/applications/boardModel'
import { useApplications } from '../../hooks/useApplications'
import SettingsLink from '../settings/SettingsLink'
import Badge from '../ui/Badge'
import { AD_CLOSED_NOTE } from '../../modules/jobs/jobHistory'
import { Notify } from '../../context/ToastContext'
import ClosedList from './ClosedList'
import CardIconButton from './CardIconButton'
import SegmentedControl from '../ui/SegmentedControl'
import FollowUpNotice from './FollowUpNotice'
import InterviewRoundDialog from './InterviewRoundDialog'
import MoveDialog from './MoveDialog'
import ReminderDialog, { hasReminder, reminderReason } from './ReminderDialog'
import { followUpNoticeFor } from '../../modules/applications/outcomeNotice'
import { isInterviewStage, labelFor } from '../../modules/applications/stageRegistry'
import { nowLocal, todayLocal as today } from '../../modules/applications/localDay'

const NO_IDS = new Set()

function Card({ card, settings, busy, error, adClosed, onOpen, onReminder, onMove, onAddRound, onDragStart, onDragEnd }) {
  return (
    <li
      draggable={!busy}
      aria-busy={busy || undefined}
      onDragStart={(e) => onDragStart(e, card)}
      onDragEnd={onDragEnd}
      className={`rounded-lg border border-stone-200 bg-white p-3 text-sm shadow-sm dark:border-stone-700 dark:bg-stone-900 ${busy ? 'opacity-60' : 'cursor-grab'}`}
    >
      <div className="flex items-start justify-between gap-2">
        <button type="button" data-card-open={card.appId} onClick={() => onOpen(card)} className="block min-w-0 flex-1 text-left">
          <span className="block font-medium text-stone-900 dark:text-stone-100">{card.company || '—'}</span>
          <span className="block text-stone-600 dark:text-stone-400">{card.title || '—'}</span>
        </button>
        <div className="flex shrink-0 items-center gap-1">
          {hasReminder(card) && (
            <CardIconButton
              icon={Bell}
              tone="amber"
              label="Reminder"
              detail={reminderReason(card.next)}
              data-reminder-for={card.appId}
              disabled={busy}
              onClick={() => onReminder(card)}
            />
          )}
          <CardIconButton icon={ArrowRightLeft} label="Move" data-move-for={card.appId} disabled={busy} onClick={() => onMove(card)} />
        </div>
      </div>
      {adClosed && <p className="mt-1"><span title={AD_CLOSED_NOTE}><Badge variant="low">Ad closed</Badge></span></p>}
      {card.next && (
        <p className={`mt-1 text-xs ${card.next.state === 'due' ? 'font-medium text-amber-700 dark:text-amber-300' : card.next.state === 'upcoming' ? 'font-medium text-teal-700 dark:text-teal-300' : 'text-stone-400 dark:text-stone-500'}`}>
          {card.next.label}{card.next.state === 'due' && card.next.when === 'overdue' ? ' · overdue' : ''}
        </p>
      )}
      <p className={`mt-1 text-xs ${card.stale ? 'text-amber-700 dark:text-amber-300' : 'text-stone-500'}`}>
        {card.days === null ? 'Days in stage unknown (no date recorded)' : `${card.days} day${card.days === 1 ? '' : 's'} in stage`}
        {card.stale && ' · stale'}
      </p>
      {isInterviewStage(settings, card.column) && (
        <button type="button" disabled={busy} onClick={() => onAddRound(card)} className="mt-2 text-xs font-medium text-teal-700 hover:underline disabled:opacity-60 dark:text-teal-300">Add round</button>
      )}
      {error && <p role="alert" className="mt-1 text-xs text-red-700 dark:text-red-300">{error}</p>}
    </li>
  )
}

/** The Kanban board: columns from the stage registry, cards from the application store. */
export default function ApplicationBoard({ onOpenJob, adClosed = NO_IDS }) {
  const applications = useApplications()
  const [busy, setBusy] = useState({})
  const [errors, setErrors] = useState({})
  const [notice, setNotice] = useState(null)
  const [dragging, setDragging] = useState(null)
  const [overColumn, setOverColumn] = useState(null)
  const [followUp, setFollowUp] = useState(false) // the follow-up email notice, after a saved manual Ghosted or Rejected
  const [segment, setSegment] = useState('active') // Active (the columns) or Closed
  const [reminding, setReminding] = useState(null) // the card whose reminder dialog is open
  const [focusAfter, setFocusAfter] = useState(null) // { appId, attr }: the card button (reminder or move) that gets the focus back once its dialog is closed
  const [moving, setMoving] = useState(null) // the card whose Move dialog is open
  const [asking, setAsking] = useState(null) // { card, toStage|null }: a move into Interview, or Add round, waiting for the round's name and date and time

  const board = useMemo(
    () => (applications.status === 'ready' ? buildBoard(applications.store, applications.settings, nowLocal()) : null),
    [applications.status, applications.store, applications.settings],
  )

  // Focus returns to the button that opened the dialog when it closes. A saved action usually removes the reminder (or moves the card to
  // another column), so the button is found by its appId after the render (once the card's write has finished), falling back to the
  // card's own open button; and only while nothing else holds the focus (a click elsewhere is never overridden).
  useEffect(() => {
    if (!focusAfter || reminding || moving || busy[focusAfter.appId]) return
    const all = [...document.querySelectorAll('[data-reminder-for],[data-move-for],[data-card-open]')]
    const el = all.find((b) => b.getAttribute(focusAfter.attr) === focusAfter.appId && !b.disabled) ?? all.find((b) => b.dataset.cardOpen === focusAfter.appId)
    if (!el) return
    if (document.activeElement && document.activeElement !== document.body) setFocusAfter(null)
    else { el.focus(); setFocusAfter(null) }
  }, [focusAfter, reminding, moving, board, busy])

  if (applications.status === 'error') return <Alert variant="error" title="The application tracker could not be loaded">{applications.error}</Alert>
  if (!board) return <p className="text-sm text-stone-500">Loading the application tracker…</p>
  if (applications.settings.trackingEnabled === false) {
    return <Alert variant="info" title="Application tracking is off">Switch it on in <SettingsLink section="application-tracking">Settings → Applications</SettingsLink>. Nothing was deleted.</Alert>
  }

  // `round` is { name, at }: the first round of a move into the Interview stage (the server refuses such a move without one)
  const handleMove = async (card, toStage, round) => {
    if (isInterviewStage(applications.settings, toStage) && card.column !== toStage && !round) {
      setAsking({ card, toStage })
      return
    }
    await guarded(card, () => moveApplication(card.appId, { toStage, ...(round ? { interviewName: round.name, interviewAt: round.at } : {}) }))
  }

  const openReminder = (card) => setReminding(card)
  const closeReminder = (card) => { setReminding(null); setFocusAfter({ appId: card.appId, attr: 'data-reminder-for' }) }
  const openMove = (card) => setMoving(card)
  const closeMove = (card) => { setMoving(null); setFocusAfter({ appId: card.appId, attr: 'data-move-for' }) }

  // Add round on a card in the Interview stage: one more `interview_set` event for the stage it is in
  const handleAddRound = (card) => setAsking({ card, toStage: null })
  const addRound = (card, round) => guarded(card, () => addEvent(card.appId, { type: 'interview_set', data: { stage: card.column, at: round.at, name: round.name } }))

  // a write for one card: busy while it runs; a failure is shown on the card and the cache stays as it was
  const guarded = async (card, write) => {
    setBusy((b) => ({ ...b, [card.appId]: true }))
    setErrors((e) => ({ ...e, [card.appId]: null }))
    setFollowUp(false)
    try {
      // the notice is decided from the server's answer: a refused or failed write has none
      if (followUpNoticeFor([await write()])) setFollowUp(true)
    } catch (e) {
      setErrors((prev) => ({ ...prev, [card.appId]: e.message }))
    } finally {
      setBusy((b) => ({ ...b, [card.appId]: false }))
    }
  }

  const trackingOn = applications.settings.trackingEnabled !== false
  const decide = (column) => dragging && dropDecision(applications.settings, dragging, column.key, { busy: Boolean(busy[dragging.appId]), trackingEnabled: trackingOn })

  const handleDragStart = (e, card) => {
    e.dataTransfer.effectAllowed = 'move'
    e.dataTransfer.setData('text/plain', card.appId)
    setDragging(card)
  }

  const endDrag = () => {
    setDragging(null)
    setOverColumn(null)
  }

  const handleDrop = (e, column) => {
    e.preventDefault()
    const decision = decide(column)
    const card = dragging
    endDrag()
    if (decision?.action === 'move') handleMove(card, decision.toStage)
  }

  const handleOpen = (card) => {
    const opened = card.jobId ? onOpenJob(card.jobId) : false
    setNotice(opened ? null : `"${card.company || card.title}" was saved without a job id, so it has no details page to open.`)
  }

  const footnote = boardFootnote(board)
  const segments = [
    { id: 'active', label: 'Active' },
    { id: 'closed', label: `Closed (${board.closed})` },
  ]
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <SegmentedControl options={segments} value={segment} onChange={setSegment} label="Which part of the board" />
        {applications.settings.followUpReminders === false && <span className="text-xs text-stone-500">Follow-up reminders are off, so no card shows one. Switch them on in <SettingsLink section="application-tracking">Settings → Applications</SettingsLink>.</span>}
        {footnote && <span className="ml-auto text-xs text-stone-500">{footnote}</span>}
      </div>
      {reminding && (
        <ReminderDialog
          entry={{ appId: reminding.appId, jobId: reminding.jobId, company: reminding.company, title: reminding.title, ...reminding.next }}
          today={today()}
          onWritten={(result) => { if (followUpNoticeFor([result])) setFollowUp(true) }}
          onClose={() => closeReminder(reminding)}
        />
      )}
      {moving && (
        <MoveDialog
          card={moving}
          settings={applications.settings}
          onCancel={() => closeMove(moving)}
          onConfirm={(toStage, round) => {
            const card = moving
            closeMove(card)
            // the same entry as a drop: a move into Interview with its round is written by `handleMove` either way
            handleMove(card, toStage, round)
          }}
        />
      )}
      {asking && (
        <InterviewRoundDialog
          title={asking.toStage ? 'First interview round' : 'Add round'}
          intro={`${asking.card.company ? `${asking.card.company}: ` : ''}${asking.toStage ? `moving to ${labelFor(asking.toStage, applications.settings)}. ` : ''}A past time is fine.`}
          confirmLabel={asking.toStage ? 'Move' : 'Add round'}
          onCancel={() => setAsking(null)}
          onConfirm={(round) => {
            const { card, toStage } = asking
            setAsking(null)
            if (toStage) handleMove(card, toStage, round)
            else addRound(card, round)
          }}
        />
      )}
      {followUp && <FollowUpNotice onDismiss={() => setFollowUp(false)} />}
      <Notify when={notice} token={notice} kind="edited" title="Application">{notice}</Notify>
      {segment === 'closed' && <ClosedList closedList={board.closedList} onOpen={handleOpen} />}
      {segment === 'active' && board.total === 0 && <p className="text-sm text-stone-600 dark:text-stone-400">No applications in the tracker yet. Open a job and use Mark applied.</p>}
      {segment === 'active' && (
        <div className="flex gap-3 overflow-x-auto pb-2">
          {board.columns.map((column) => (
            <section
              key={column.key}
              aria-label={column.label}
              onDragOver={(e) => {
                if (decide(column)?.action !== 'move') return
                e.preventDefault()
                e.dataTransfer.dropEffect = 'move'
                if (overColumn !== column.key) setOverColumn(column.key)
              }}
              onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget) && overColumn === column.key) setOverColumn(null) }}
              onDrop={(e) => handleDrop(e, column)}
              className={`min-w-[16rem] flex-1 rounded-xl border p-3 ${overColumn === column.key
                ? 'border-teal-500 bg-teal-50 ring-2 ring-teal-300 dark:border-teal-500 dark:bg-teal-950/30 dark:ring-teal-700'
                : 'border-stone-200 bg-stone-50 dark:border-stone-800 dark:bg-stone-950/40'}`}
            >
              <h3 className="mb-2 flex items-center justify-between text-xs font-semibold uppercase tracking-wide text-stone-600 dark:text-stone-400">
                {column.label}
                <span className="rounded-tag bg-stone-200 px-2 py-0.5 text-stone-700 dark:bg-stone-800 dark:text-stone-300">{column.cards.length}</span>
              </h3>
              <ul className="space-y-2">
                {column.cards.map((card) => (
                  <Card key={card.appId} card={card} adClosed={adClosed.has(card.jobId)} settings={applications.settings} busy={Boolean(busy[card.appId])} error={errors[card.appId]} onOpen={handleOpen} onReminder={openReminder} onMove={openMove} onAddRound={handleAddRound} onDragStart={handleDragStart} onDragEnd={endDrag} />
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}
    </div>
  )
}
