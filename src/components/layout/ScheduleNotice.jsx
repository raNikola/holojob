import { useScheduleNotice, noticeText } from '../../modules/schedule/noticeClient'
import { openActivity } from '../../modules/appNavigation'

/**
 * One line at the top of the app when scheduled runs ended Failed, Partial or Skipped since the owner last opened Activity, with a link to Activity.
 * Opening Activity clears it (the server keeps the marker). Status and count only.
 */
export default function ScheduleNotice() {
  const notice = useScheduleNotice()
  if (!notice.count) return null
  return (
    <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-900 dark:border-amber-900/50 dark:bg-amber-950/40 dark:text-amber-200" data-testid="schedule-notice">
      <span>{noticeText(notice)}.</span>
      <button type="button" onClick={() => openActivity()} className="rounded font-medium underline underline-offset-2 hover:text-amber-950 focus:outline-none focus:ring-2 focus:ring-teal-500/60 dark:hover:text-amber-50">Open Activity</button>
    </div>
  )
}
