import { buildIntelligenceExport } from '../intelligence/intelligenceExport.js'
import { ensureApiAvailable } from '../../utils/apiAvailability.js'
import { announceSaveRefused } from './saveRefused.js'
import { candidateIsDemo, flushCandidate } from '../candidate/candidateClient.js'

export async function saveIntelligenceToDataDir(intelligence) {
  if (!candidateIsDemo()) { // the server is the master: `saveIntelligence` wrote through the client; this waits for it
    const done = await flushCandidate()
    return done.ok ? { ok: true } : { ok: false, reason: 'not saved' }
  }
  const available = await ensureApiAvailable()
  if (!available) {
    return { ok: false, reason: 'API unavailable' }
  }
  if (!intelligence) {
    return { ok: false, reason: 'no intelligence' }
  }
  try {
    const res = await fetch('/api/intelligence/save', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ intelligence: buildIntelligenceExport(intelligence) }),
    })
    const data = await res.json()
    if (!res.ok) {
      if (res.status === 409 && data.code === 'would_lose_data') announceSaveRefused('intelligence') // the save guard (scripts/save-guard.js)
      throw new Error(data.error || 'Save failed')
    }
    return { ok: true, ...data }
  } catch (e) {
    return { ok: false, reason: e.message }
  }
}
