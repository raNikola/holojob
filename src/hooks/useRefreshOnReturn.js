import { useEffect, useRef } from 'react'

/** A tab that was in the background this long or longer is read again when it comes back. */
export const RETURN_AFTER_MS = 60 * 1000

/** Whether a tab that was hidden for `hiddenMs` should read again now. A short look away (switching windows) does not. */
export const shouldRefreshOnReturn = (hiddenMs, minMs = RETURN_AFTER_MS) => Number.isFinite(hiddenMs) && hiddenMs >= minMs

/**
 * A page left open in a background tab does not hear about a run that started and ended meanwhile (a scheduled one, started by the server with no browser involved).
 * When the tab comes back after `minMs` or more, `onReturn` runs once: the Jobs holder asks for the run status and reads the list again where it stands. No timer.
 */
export function useRefreshOnReturn(onReturn, { enabled = true, minMs = RETURN_AFTER_MS, now = Date.now } = {}) {
  const latest = useRef(onReturn)
  useEffect(() => { latest.current = onReturn }, [onReturn])
  useEffect(() => {
    if (!enabled) return undefined
    let hiddenAt = document.visibilityState === 'hidden' ? now() : null
    const onChange = () => {
      if (document.visibilityState === 'hidden') {
        hiddenAt = hiddenAt ?? now()
        return
      }
      const away = hiddenAt === null ? NaN : now() - hiddenAt
      hiddenAt = null
      if (shouldRefreshOnReturn(away, minMs)) latest.current?.()
    }
    document.addEventListener('visibilitychange', onChange)
    return () => document.removeEventListener('visibilitychange', onChange)
  }, [enabled, minMs, now])
}
