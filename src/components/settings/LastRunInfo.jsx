import { useEffect, useId, useRef, useState } from 'react'
import { Info } from 'lucide-react'
import { fetchRun } from '../../modules/activity/activityClient'
import { outcomeLabel, statusSentence } from '../../modules/activity/runView'
import { openActivity } from '../../modules/appNavigation'
import { formatInZone } from '../../modules/schedule/scheduleDraft'

const CHIP = 'pointer-events-none absolute bottom-full left-0 z-30 mb-1 w-64 max-w-[80vw] whitespace-normal rounded-lg bg-stone-900 p-2 text-left text-xs font-normal leading-snug text-stone-50 shadow-lg dark:bg-stone-100 dark:text-stone-900'

/**
 * The (i) next to a schedule's last-run badge. Hover or keyboard focus opens a small chip: the status, the time and the reason in words (read from the run once, when the
 * chip first opens). A click or tap goes straight to Activity with that run open. Status and the sentences are the Activity screen's own, so the two never differ.
 */
export default function LastRunInfo({ last, zone, fetchFn }) {
  const id = useId()
  const [hover, setHover] = useState(false)
  const [focus, setFocus] = useState(false)
  const [run, setRun] = useState(null) // the run record once read; 'gone' when the server no longer has it
  const asked = useRef(false)
  const open = hover || focus

  useEffect(() => {
    if (!open || asked.current || !last?.runId) return
    asked.current = true
    fetchRun(last.runId, 0, fetchFn ? { fetchFn } : undefined).then((data) => setRun(data.run)).catch(() => setRun('gone'))
  }, [open, last?.runId, fetchFn])

  if (!last?.runId) return null
  const status = run && run !== 'gone' ? outcomeLabel(run) : null
  const sentence = run && run !== 'gone' ? statusSentence(run) : null
  const when = last.scheduledAt ? formatInZone(Date.parse(last.scheduledAt), zone) : null
  return (
    <span className="group relative inline-flex" onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}>
      <button
        type="button"
        aria-label="Last run details: open it in Activity"
        aria-describedby={id}
        onFocus={() => setFocus(true)}
        onBlur={() => setFocus(false)}
        onClick={() => openActivity({ runId: last.runId })}
        className="inline-flex h-11 w-8 items-center justify-center rounded-lg text-stone-600 hover:bg-stone-100 hover:text-stone-900 focus:outline-none focus:ring-2 focus:ring-teal-500/60 active:bg-stone-200 dark:text-stone-300 dark:hover:bg-stone-800 dark:hover:text-stone-50 dark:active:bg-stone-700"
      >
        <Info className="h-4 w-4" aria-hidden="true" />
      </button>
      <span id={id} role="tooltip" className={`${CHIP} ${open ? 'block' : 'hidden'}`}>
        <span className="block font-semibold">{status ?? 'Last run'}</span>
        {when && <span className="block">{when}</span>}
        {sentence && <span className="mt-1 block">{sentence}</span>}
        {!run && <span className="mt-1 block">Reading the run…</span>}
        {run === 'gone' && <span className="mt-1 block">The run record could not be read. Open Activity for it.</span>}
        <span className="mt-1 block opacity-80">Click to open it in Activity.</span>
      </span>
    </span>
  )
}
