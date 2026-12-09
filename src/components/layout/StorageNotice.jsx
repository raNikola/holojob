import { useEffect, useState } from 'react'
import SettingsLink from '../settings/SettingsLink'
import { useToast } from '../../context/ToastContext'
import { useStorageHealth } from '../../hooks/useStorageHealth'
import { ERROR_NOTICE, LEAN_NOTICE, MINIMAL_NOTICE, MISSING_NOTICE, NEAR_NOTICE, NO_SOURCE_TEXT_NOTICE } from '../../modules/jobs/storageNoticeText.js'

export const DISMISSED_KEY = 'holojob.storageNotice.dismissed'

const readDismissed = () => {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(DISMISSED_KEY) || '[]')
    return Array.isArray(parsed) ? parsed : []
  } catch { return [] }
}
const writeDismissed = (keys) => {
  try { window.localStorage.setItem(DISMISSED_KEY, JSON.stringify(keys)) } catch { /* the dismissal then lasts for this visit only */ }
}

/**
 * How the browser holds the job list, when it is not simply "all of it" (S8a), as bottom-right toasts. The error and the missing-texts
 * notices cannot be closed. The others stay until dismissed, and the dismissal is remembered in this browser (localStorage, by notice).
 */
export default function StorageNotice() {
  const health = useStorageHealth()
  const { toast, dismiss: dismissToast } = useToast()
  const [dismissed, setDismissed] = useState(readDismissed)
  const notes = []
  if (health.level === 'error') notes.push({ key: 'error', kind: 'error', text: ERROR_NOTICE, backup: true })
  else if (health.level === 'minimal') notes.push({ key: 'minimal', kind: 'warn', text: MINIMAL_NOTICE(health.droppedText) })
  else if (health.level === 'lean') notes.push({ key: 'lean', kind: 'warn', text: LEAN_NOTICE })
  else if (health.level === 'near') notes.push({ key: 'near', kind: 'info', text: NEAR_NOTICE(health.percent) })
  if (health.textsMissing > 0) notes.push({ key: 'missing', kind: 'warn', text: MISSING_NOTICE(health.textsMissing), permanent: true })
  if (health.textsNoSourceText > 0) notes.push({ key: 'no-source-text', kind: 'info', text: NO_SOURCE_TEXT_NOTICE(health.textsNoSourceText) })
  const shown = notes.filter((note) => note.permanent || note.key === 'error' || !dismissed.includes(note.key))
  const dismissNote = (key) => {
    const next = [...new Set([...dismissed, key])]
    setDismissed(next)
    writeDismissed(next)
  }
  const signature = shown.map((note) => `${note.key}:${note.text}`).join('|')
  useEffect(() => {
    const keys = []
    for (const note of shown) {
      const closable = !note.permanent && note.key !== 'error'
      const key = `storage-${note.key}`
      keys.push(key)
      toast({
        key,
        kind: note.kind === 'error' ? 'failed' : note.kind === 'warn' ? 'warn' : 'edited',
        title: note.kind === 'info' ? 'Browser storage' : 'Browser storage is limited',
        detail: note.text,
        testId: 'storage-notice',
        autoHideMs: null,
        closable,
        onClose: () => dismissNote(note.key),
        extra: note.backup ? <span>Take a backup in <SettingsLink section="backup-restore">Settings &gt; Data &amp; backups</SettingsLink>, then free space.</span> : null,
      })
    }
    return () => keys.forEach(dismissToast)
    // The notices are rebuilt from the health on every render; their text decides when they are raised again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature, toast, dismissToast])
  return null
}
