import { useEffect, useState } from 'react'

/**
 * `flag`, but only once it has been true for `delayMs` without a break (owner brief 2026-12-09: a wait shorter than about 150 ms shows no loader, so a quick change
 * does not flicker). It goes back to false at once when `flag` does.
 */
export function useDelayedFlag(flag, delayMs = 150) {
  const [shown, setShown] = useState(false)
  useEffect(() => {
    if (!flag) {
      setShown(false)
      return undefined
    }
    const timer = setTimeout(() => setShown(true), delayMs)
    return () => clearTimeout(timer)
  }, [flag, delayMs])
  return flag && shown
}
