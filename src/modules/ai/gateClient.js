/** Browser side of the AI budget gate routes (scripts/ai-settings-handler.js, GET /api/ai/usage). */

async function parse(res) {
  const body = await res.json().catch(() => ({}))
  return { status: res.status, body }
}

export async function loadGateUsage() {
  const res = await fetch('/api/ai/usage')
  const { body } = await parse(res)
  if (!res.ok) throw new Error(body.error || `Could not read AI usage (${res.status})`)
  return body
}

async function put(path, payload) {
  const res = await fetch(path, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  const { status, body } = await parse(res)
  if (status === 409) return { ok: false, needsConfirm: true, increases: body.increases || [] }
  if (!res.ok) return { ok: false, errors: body.errors || [body.error || `Save failed (${status})`] }
  return body
}

/** Resolves { ok } | { needsConfirm, increases } | { errors }. Pass confirm: true only after the owner agreed. */
export const GATE_SETTINGS_SAVED_EVENT = 'holojob:gate-settings-saved'

/** The Settings period of the Jobs screen's Active list, in days, or null when it cannot be read: code supplies no number of its own. */
export async function loadActiveWindowDays() {
  try {
    const days = (await loadGateUsage()).settings?.activeWindowDays
    return Number.isInteger(days) && days >= 1 && days <= 365 ? days : null
  } catch {
    return null
  }
}

/** Settings minFitScore (the recommended line, whole number 0..100), or null when it cannot be read: code supplies no number of its own. */
export async function loadMinFitScore() {
  try {
    const value = (await loadGateUsage()).settings?.minFitScore
    return Number.isInteger(value) && value >= 0 && value <= 100 ? value : null
  } catch {
    return null
  }
}

// The list-view options (owner decision 2026-12-01: they left Settings for the Jobs page). They stay in the one Settings file (data/ai/settings.json): the
// server's list and the browser's own list both read them there, and a request parameter for them is refused. The Jobs page edits only these keys.
export const LIST_OPTION_KEYS = ['minFitScore', 'matchHighPercent', 'matchMainPercent', 'recommendedPercentile', 'rankExcludeClosed', 'hideForeignLanguageAds', 'rankWeightAdAge', 'rankWeightReposts', 'rankWeightAuthUnconfirmed', 'rankWeightModeNotStated']

/** The four list-order adjustments: Settings > Job search > List order (owner decision 2026-12-10; they were in the Jobs page's List options). */
export const LIST_ORDER_KEYS = ['rankWeightAdAge', 'rankWeightReposts', 'rankWeightAuthUnconfirmed', 'rankWeightModeNotStated']
/** The Jobs page's list-options modal (the settings icon): the fit line, the match thresholds, the top-N cut and the closed switch. */
export const LIST_MODAL_KEYS = LIST_OPTION_KEYS.filter((key) => !LIST_ORDER_KEYS.includes(key))

const text = (v) => (v == null ? '' : String(v))
const required = (v) => (String(v).trim() === '' ? NaN : Number(v))

/**
 * The application defaults of the modal's options, as python/llm/ai_gate.py DEFAULT_SETTINGS writes them (a test keeps the two in step). "Restore defaults" in the list
 * options puts these into the modal's draft; nothing is saved until Apply.
 */
export const LIST_OPTION_DEFAULTS = Object.freeze({ minFitScore: 70, matchHighPercent: 90, matchMainPercent: 65, recommendedPercentile: null, rankExcludeClosed: true, hideForeignLanguageAds: true })

/** The modal's options as form text from the stored Settings object (an unset percentile reads empty). */
export function listOptionsForm(s = {}) {
  return {
    minFitScore: text(s.minFitScore), matchHighPercent: text(s.matchHighPercent), matchMainPercent: text(s.matchMainPercent), recommendedPercentile: text(s.recommendedPercentile), rankExcludeClosed: Boolean(s.rankExcludeClosed), hideForeignLanguageAds: s.hideForeignLanguageAds !== false,
  }
}

/** Only the modal's keys, as the partial settings object to save: an empty percentile is null (off); an empty number is NaN, which the server refuses in words. */
export function listOptionsPatch(form) {
  return {
    minFitScore: required(form.minFitScore),
    matchHighPercent: required(form.matchHighPercent),
    matchMainPercent: required(form.matchMainPercent),
    recommendedPercentile: String(form.recommendedPercentile).trim() === '' ? null : Number(form.recommendedPercentile),
    rankExcludeClosed: Boolean(form.rankExcludeClosed),
    hideForeignLanguageAds: Boolean(form.hideForeignLanguageAds),
  }
}

/** The list-order adjustments as form text (an unset weight reads 0). */
export function listOrderForm(s = {}) {
  return Object.fromEntries(LIST_ORDER_KEYS.map((key) => [key, text(s[key] ?? 0)]))
}

/** Only the four adjustments, as the partial settings object to save (an empty number is NaN, which the server refuses in words). */
export function listOrderPatch(form) {
  return Object.fromEntries(LIST_ORDER_KEYS.map((key) => [key, required(form[key])]))
}

export async function saveGateSettings(settings, confirm = false) {
  const result = await put('/api/ai/settings', { settings, confirm })
  if (result?.ok && typeof window !== 'undefined') window.dispatchEvent(new Event(GATE_SETTINGS_SAVED_EVENT))
  return result
}
export const saveGatePricing = (entries, confirm = false) => put('/api/ai/pricing', { entries, confirm })

/** The per-feature tiers with `feature` set to `tier`, or null for '' (the server then removes it and the AI Provider's tier applies). The server
 * merges this map into the stored one, so a feature left out would keep its tier. Other features are kept. */
export function withFeatureTier(tiers, feature, tier) {
  const rest = Object.fromEntries(Object.entries(tiers || {}).filter(([key]) => key !== feature))
  return { ...rest, [feature]: tier === 'flex' || tier === 'standard' ? tier : null }
}

/** The form's text fields as the settings object the server validates ('' for a call limit means none). */
export function settingsFromForm(form) {
  const num = (v) => (v === '' || v == null ? NaN : Number(v))
  const count = (v) => (String(v).trim() === '' ? null : num(v))
  // A number, or NaN for an empty field: the server refuses it with its own message, so an empty field is never saved as something else.
  const required = (v) => (String(v).trim() === '' ? NaN : num(v))
  return {
    currency: String(form.currency).trim().toUpperCase(),
    dailyLimit: num(form.dailyLimit),
    monthlyLimit: num(form.monthlyLimit),
    maxCallsDaily: count(form.maxCallsDaily),
    maxCallsMonthly: count(form.maxCallsMonthly),
    runLimitUsd: count(form.runLimitUsd),
    runLimitAds: count(form.runLimitAds),
    classifyRetries: required(form.classifyRetries),
    matchTarget: required(form.matchTarget),
    allowEngineFill: Boolean(form.allowEngineFill),
    fitServiceTier: form.fitServiceTier === 'standard' ? 'standard' : 'flex',
    fitStandardReask: Boolean(form.fitStandardReask),
    allowJobopsFit: Boolean(form.allowJobopsFit),
    allowQualification: Boolean(form.allowQualification),
    // One tier per step that has its own (reading, role classification, engine fill); '' removes it, and the default tier of the AI Provider applies.
    featureServiceTiers: withFeatureTier(withFeatureTier(withFeatureTier(withFeatureTier(form.featureServiceTiers, 'enrichment', form.readingServiceTier),
      'fit3-classify', form.classificationServiceTier), 'evidence-matcher', form.engineServiceTier), 'qualification', form.matchingServiceTier),
    jobsPageSize: required(form.jobsPageSize),
    activeWindowDays: required(form.activeWindowDays),
    estimatedOutputTokens: num(form.estimatedOutputTokens),
    timezone: String(form.timezone).trim(),
    automation: { enabled: Boolean(form.automationEnabled) },
    claudeCodeSubscription: {
      enabled: Boolean(form.subscriptionEnabled),
      maxCallsDaily: num(form.subscriptionMaxCallsDaily),
      features: form.subscriptionFeatures,
    },
  }
}

/** The subscription allowlist with `name` added or removed (never emptied: the server needs at least one feature). */
export function withSubscriptionFeature(features, name, on) {
  const rest = (features || []).filter((f) => f !== name)
  const next = on ? [...rest, name] : rest
  return next.length ? next : features
}

export function formFromSettings(s) {
  const text = (v) => (v == null ? '' : String(v))
  return {
    currency: s.currency, dailyLimit: text(s.dailyLimit), monthlyLimit: text(s.monthlyLimit),
    maxCallsDaily: text(s.maxCallsDaily), maxCallsMonthly: text(s.maxCallsMonthly),
    runLimitUsd: text(s.runLimitUsd), runLimitAds: text(s.runLimitAds), classifyRetries: text(s.classifyRetries), matchTarget: text(s.matchTarget), allowQualification: Boolean(s.allowQualification), allowEngineFill: Boolean(s.allowEngineFill),
    fitServiceTier: s.fitServiceTier === 'standard' ? 'standard' : 'flex',
    fitStandardReask: Boolean(s.fitStandardReask),
    allowJobopsFit: Boolean(s.allowJobopsFit),
    featureServiceTiers: s.featureServiceTiers || {}, readingServiceTier: s.featureServiceTiers?.enrichment || '',
    classificationServiceTier: s.featureServiceTiers?.['fit3-classify'] || '', matchingServiceTier: s.featureServiceTiers?.qualification || '', engineServiceTier: s.featureServiceTiers?.['evidence-matcher'] || '',
    jobsPageSize: text(s.jobsPageSize),
    activeWindowDays: text(s.activeWindowDays),
    estimatedOutputTokens: text(s.estimatedOutputTokens), timezone: s.timezone,
    automationEnabled: Boolean(s.automation?.enabled),
    subscriptionEnabled: Boolean(s.claudeCodeSubscription?.enabled),
    subscriptionMaxCallsDaily: text(s.claudeCodeSubscription?.maxCallsDaily),
    subscriptionFeatures: s.claudeCodeSubscription?.features || ['jobAnalysis'],
  }
}
