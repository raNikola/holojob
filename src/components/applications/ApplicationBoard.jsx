import { useEffect, useMemo, useState } from 'react'
import { ArrowRightLeft } from 'lucide-react'
import Alert from '../ui/Alert'
import { addEvent, moveApplication } from '../../modules/applications/applicationsClient'
import { boardFootnote, buildBoard, dropDecision, moveDialogWrite } from '../../modules/applications/boardModel'
import { useApplications } from '../../hooks/useApplications'
import SettingsLink from '../settings/SettingsLink'
import Badge from '../ui/Badge'
import { AD_CLOSED_NOTE } from '../../modules/jobs/jobHistory'
import { Notify } from '../../context/ToastContext'
import DueNowPanel from './DueNowPanel'
import ClosedList from './ClosedList'
import SegmentedControl from '../ui/SegmentedControl'
import FollowUpNotice from './FollowUpNotice'
import InterviewRoundDialog from './InterviewRoundDialog'
import MoveDialog from './MoveDialog'
import { followUpNoticeFor } from '../../modules/applications/outcomeNotice'
import { isInterviewStage, labelFor } from '../../modules/applications/stageRegistry'
import { dueNow } from '../../modules/applications/nudges'
import { nowLocal, todayLocal as today } from '../../modules/applications/localDay'

const NO_IDS = new Set()

function Card({ card, settings, busy, error, adClosed, onOpen, onMoveOpen, onAddRound, onDragStart, onDragEnd }) {
  return (
    <li
      draggable={!busy}
      aria-busy={busy || undefined}
      onDragStart={(e) => onDragStart(e, card)}
      onDragEnd={onDragEnd}
      className={`rounded-lg border border-stone-200 bg-white p-3 text-sm shadow-sm dark:border-stone-700 dark:bg-stone-900 ${busy ? 'opacity-60' : 'cursor-grab'}`}
    >
      <div className="flex items-start justify-between gap-2">
        <button type="button" onClick={() => onOpen(card)} className="block min-w-0 flex-1 text-left">
          <span className="block font-medium text-stone-900 dark:text-stone-100">{card.company || '—'}</span>
          <span className="block text-stone-600 dark:text-stone-400">{card.title || '—'}</span>
        </button>
        <button
          type="button"
          data-move-for={card.appId}
          disabled={busy}
          onClick={() => onMoveOpen(card)}
          aria-label={`Move ${card.company || 'application'}`}
          title="Move to another stage or outcome"
          className="inline-flex shrink-0 items-center gap-1 rounded-md border border-stone-300 px-1.5 py-1 text-xs font-medium text-stone-700 hover:bg-stone-50 disabled:opacity-60 dark:border-stone-700 dark:text-stone-300 dark:hover:bg-stone-800"
        >
          <ArrowRightLeft className="h-3.5 w-3.5" aria-hidden="true" />
          {busy ? 'Moving…' : 'Move'}
        </button>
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
  const [segment, setSegment] = useState('active') // Active (the columns), Due now, Closed
  const [moving, setMoving] = useState(null) // the card whose Move dialog is open
  const [focusAfter, setFocusAfter] = useState(null) // the appId whose Move button gets the focus back once the dialog is closed and the card is settled
  const [asking, setAsking] = useState(null) // { card, toStage|null }: a move into Interview, or Add round, waiting for the round's name and date and time

  const board = useMemo(
    () => (applications.status === 'ready' ? buildBoard(applications.store, applications.settings, nowLocal()) : null),
    [applications.status, applications.store, applications.settings],
  )

  // Focus returns to the card's Move button after its dialog closes. A confirmed move can re-seat the card in another column, so the button
  // is found by its appId after the render, and only while nothing else holds the focus (a click elsewhere is never overridden).
  useEffect(() => {
    if (!focusAfter || moving) return
    const el = [...document.querySelectorAll('[data-move-for]')].find((b) => b.dataset.moveFor === focusAfter)
    if (!el || el.disabled) return
    if (document.activeElement && document.activeElement !== document.body) setFocusAfter(null)
    else { el.focus(); setFocusAfter(null) }
  }, [focusAfter, moving, board, busy])

  if (applications.status === 'error') return <Alert variant="error" title="The application tracker could not be loaded">{applications.error}</Alert>
  if (!board) return <p className="text-sm text-stone-500">Loading the application tracker…</p>
  if (applications.settings.trackingEnabled === false) {
    return <Alert variant="info" title="Application tracking is off">Switch it on in <SettingsLink section="application-tracking">Settings → Applications</SettingsLink>. Nothing was deleted.</Alert>
  }

  const due = dueNow(applications.store, applications.settings, nowLocal())

  // `round` is { name, at }: the first round of a move into the Interview stage (the server refuses such a move without one)
  const handleMove = async (card, toStage, round) => {
    if (isInterviewStage(applications.settings, toStage) && card.column !== toStage && !round) {
      setAsking({ card, toStage })
      return
    }
    await guarded(card, () => moveApplication(card.appId, { toStage, ...(round ? { interviewName: round.name, interviewAt: round.at } : {}) }))
  }

  const openMove = (card) => setMoving(card)
  const closeMove = (card) => { setMoving(null); setFocusAfter(card.appId) }
  // the Move dialog's choice: a stage move (its round, for Interview, was collected in the dialog) or a manual outcome event
  const confirmMove = (card, choice, round) => {
    closeMove(card)
    const write = moveDialogWrite(applications.settings, card, choice, round)
    guarded(card, () => (write.kind === 'event' ? addEvent(card.appId, write.event) : moveApplication(card.appId, write.body)))
  }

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
    { id: 'due', label: `Due now (${due.count})` },
    { id: 'closed', label: `Closed (${board.closed})` },
  ]
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <SegmentedControl options={segments} value={segment} onChange={setSegment} label="Which part of the board" />
        {footnote && <span className="ml-auto text-xs text-stone-500">{footnote}</span>}
      </div>
      {moving && <MoveDialog card={moving} settings={applications.settings} onCancel={() => closeMove(moving)} onConfirm={(choice, round) => confirmMove(moving, choice, round)} />}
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
      {segment === 'due' && (applications.settings.followUpReminders === false
        ? <p className="text-xs text-stone-500">Follow-up reminders are off, so nothing is listed as due. Switch them on in <SettingsLink section="application-tracking">Settings → Applications</SettingsLink>.</p>
        : <DueNowPanel due={due} today={today()} onWritten={(result) => { if (followUpNoticeFor([result])) setFollowUp(true) }} onOpen={(entry) => handleOpen(entry)} />)}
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
                  <Card key={card.appId} card={card} adClosed={adClosed.has(card.jobId)} settings={applications.settings} busy={Boolean(busy[card.appId])} error={errors[card.appId]} onOpen={handleOpen} onMoveOpen={openMove} onAddRound={handleAddRound} onDragStart={handleDragStart} onDragEnd={endDrag} />
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}
    </div>
  )
}
