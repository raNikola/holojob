import { useEffect, useState } from 'react'
import { GATE_SETTINGS_SAVED_EVENT, loadGateUsage } from '../ai/gateClient'
import { rankingConfigOf } from './rankingLayer'

/**
 * The ranking layer's Settings (weights, closed exclusion, percentile cut; owner brief 2026-12-01) for the lists the browser works out itself and for Job
 * Details. `null` until the server has answered or when it cannot: the layer is then off and the plain order and cut stand. Read again whenever Settings are saved.
 */
export function useRankingSettings({ enabled = true } = {}) {
  const [config, setConfig] = useState(null)
  useEffect(() => {
    if (!enabled) return undefined
    let alive = true
    const read = () => loadGateUsage().then((usage) => { if (alive) setConfig(rankingConfigOf(usage?.settings)) }, () => { if (alive) setConfig(null) })
    read()
    window.addEventListener(GATE_SETTINGS_SAVED_EVENT, read)
    return () => {
      alive = false
      window.removeEventListener(GATE_SETTINGS_SAVED_EVENT, read)
    }
  }, [enabled])
  return config
}
