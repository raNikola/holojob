import { useEffect, useState } from 'react'
import { GATE_SETTINGS_SAVED_EVENT, loadMinFitScore } from '../ai/gateClient'

/**
 * Settings minFitScore, the line of the recommended list (owner decision 2026-12-01). `null` until the server has answered, or when it cannot:
 * the list then shows every active ad and says so, instead of guessing a number. Read again whenever the owner saves Settings.
 */
export function useMinFitScore({ enabled = true } = {}) {
  const [value, setValue] = useState(null)
  useEffect(() => {
    if (!enabled) return undefined
    let alive = true
    const read = () => loadMinFitScore().then((next) => { if (alive) setValue(next) })
    read()
    window.addEventListener(GATE_SETTINGS_SAVED_EVENT, read)
    return () => {
      alive = false
      window.removeEventListener(GATE_SETTINGS_SAVED_EVENT, read)
    }
  }, [enabled])
  return value
}
