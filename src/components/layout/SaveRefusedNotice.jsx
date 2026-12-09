import { useEffect } from 'react'
import { useToast } from '../../context/ToastContext'
import { SAVE_REFUSED_EVENT, refusedNoticeText } from '../../modules/jobs/saveRefused.js'

/** A failed toast when the server refuses a save that would wipe filled-in settings (save guard). One per file; closable. */
export default function SaveRefusedNotice() {
  const { toast } = useToast()
  useEffect(() => {
    const onRefused = (event) => {
      const what = event.detail?.what === 'intelligence' ? 'intelligence' : 'profile'
      toast({ key: `save-refused-${what}`, kind: 'failed', title: 'Save refused', detail: refusedNoticeText(what), testId: 'save-refused-notice', autoHideMs: null })
    }
    window.addEventListener(SAVE_REFUSED_EVENT, onRefused)
    return () => window.removeEventListener(SAVE_REFUSED_EVENT, onRefused)
  }, [toast])
  return null
}
