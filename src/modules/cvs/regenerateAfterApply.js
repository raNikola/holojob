import { validateProfileForIntelligence } from '../intelligence/intelligenceValidators'
import { regenerateIntelligence, saveIntelligence } from '../intelligence/intelligenceExport'
import { saveIntelligenceToDataDir } from '../jobs/intelligenceSync'

/**
 * What the "Regenerate Intelligence" button does (validate, regenerate, keep in the
 * browser, sync to disk), reporting each way it can fail instead of ignoring it.
 * Local and rule-based: no model is called.
 * Returns { ok, error? }; ok means regenerated and synced.
 */
export async function regenerateAndSync(profile) {
  const validation = validateProfileForIntelligence(profile)
  if (!validation.valid) return { ok: false, error: validation.errors.join(' ') }
  let generated
  try {
    generated = regenerateIntelligence(profile)
    saveIntelligence(generated)
  } catch (e) {
    return { ok: false, error: e.message || 'Failed to regenerate intelligence.' }
  }
  const synced = await saveIntelligenceToDataDir(generated)
  if (!synced.ok) return { ok: false, error: `Regenerated in the browser, but not synced to disk: ${synced.reason}` }
  return { ok: true }
}

/**
 * What "Save profile" does in the profile Review step (owner brief 2026-12-15): the profile is already kept (the screen syncs it as it changes), so saving also runs
 * the same function as "Regenerate Intelligence" and a profile change reaches scoring in one click. A refusal (validation, generator, sync) never undoes the save:
 * the profile stays saved and the message says why the intelligence was not refreshed. Local and rule-based: no model, no paid step. Recalculate scores stays a
 * separate action (the message says so).
 * Returns { kind, title, detail } for a toast.
 */
export async function saveProfileAndRegenerate(profile) {
  const result = await regenerateAndSync(profile)
  if (result.ok) return { kind: 'activated', title: 'Profile saved', detail: 'The intelligence was refreshed from it. Run Recalculate scores to apply it to the ads.' }
  return { kind: 'failed', title: 'Profile saved, intelligence not refreshed', detail: result.error }
}
