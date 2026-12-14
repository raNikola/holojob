import Button from '../ui/Button'
import { FOLLOW_UP_NOTICE } from '../../modules/applications/outcomeNotice'

/** The one-time follow-up email notice after a saved Ghosted, Rejected or Position closed outcome. Shows a message only; writes nothing. */
export default function FollowUpNotice({ onDismiss }) {
  return (
    <div role="status" className="flex items-center justify-between gap-3 rounded-lg border border-stone-200 bg-stone-50 p-3 text-sm text-stone-800 dark:border-stone-700 dark:bg-stone-900 dark:text-stone-200">
      <span>{FOLLOW_UP_NOTICE}</span>
      <Button variant="ghost" onClick={onDismiss}>Dismiss</Button>
    </div>
  )
}
