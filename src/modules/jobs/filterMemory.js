// Per-tab filter memory (owner brief 2026-12-11): Active and History each remember their last filters, independently. Switching the tab puts the other tab's filters back;
// "Clear all" empties the current tab's only, because only the current tab's set is live. What is remembered is the user filters `CLEAR_ALL_FILTERS` names (Search, Location,
// Source, Provider, Company, Status, the checkboxes, the salary range), plus History's "seen recently" box. The view (`fitView`), the list options and the sort are not user
// filters and are not remembered here. It follows the browser's UI-state storage policy (docs/redesign/BROWSER_STORAGE_POLICY.md): one small session key, never sent anywhere.
import { CLEAR_ALL_FILTERS } from './jobFilters.js'
import { DEFAULT_FILTERS } from './jobStorage.js'

export const MEMORY_KEY = 'job-dashboard-jobs-filter-memory' // session storage: lost on tab close, like the open tab (browserStorage/allowlist.js)
const MODES = ['active', 'all']
const USER_KEYS = Object.keys(CLEAR_ALL_FILTERS)

/** The user filters of a filters object, nothing else. */
export const userFiltersOf = (filters) => Object.fromEntries(USER_KEYS.filter((key) => filters && key in filters).map((key) => [key, filters[key]]))

/** What a tab that was never visited starts with: the defaults (the profile's salary range still applies, as for a first visit). */
const FRESH = userFiltersOf(DEFAULT_FILTERS)

/**
 * The live filters with the user filters REPLACED by `saved` (a tab's own set), not merged over: a key `saved` does not hold (a typed salary range, which the defaults
 * have no key for) is removed, so nothing of the other tab stays behind. The view (`fitView`) and every other non-user key are kept.
 */
export const withTabFilters = (filters, saved) => ({ ...Object.fromEntries(Object.entries(filters ?? {}).filter(([key]) => !USER_KEYS.includes(key))), ...saved })

export function readMemory(storage = globalThis.sessionStorage) {
  try {
    const parsed = JSON.parse(storage?.getItem(MEMORY_KEY) ?? 'null')
    if (!parsed || typeof parsed !== 'object') return {}
    return Object.fromEntries(MODES.filter((mode) => parsed[mode] && typeof parsed[mode].filters === 'object').map((mode) => [mode, { filters: userFiltersOf(parsed[mode].filters), recent: parsed[mode].recent === true }]))
  } catch {
    return {}
  }
}

export function writeMemory(memory, storage = globalThis.sessionStorage) {
  try {
    storage?.setItem(MEMORY_KEY, JSON.stringify(memory))
  } catch { /* a full or blocked storage only costs the memory, never the list */ }
}

/** Whether `mode` already holds exactly these filters (or they are the defaults of a tab never visited): then there is nothing new to remember and nothing is written. */
export function isRemembered(memory, mode, filters, recent = false) {
  const back = recall(memory, mode)
  return JSON.stringify(userFiltersOf({ ...FRESH, ...filters })) === JSON.stringify(back.filters) && (mode !== 'all' || back.recent === (recent === true))
}

/** The memory with `mode`'s filters (and History's "seen recently") as they are now. */
export const remember = (memory, mode, filters, recent = false) => ({ ...memory, [mode]: { filters: userFiltersOf(filters), recent: mode === 'all' && recent === true } })

/** `{ filters, recent }` to put back for `mode`: what it remembers, else the defaults. */
export function recall(memory, mode) {
  const saved = memory?.[mode]
  return saved ? { filters: { ...FRESH, ...saved.filters }, recent: saved.recent === true } : { filters: { ...FRESH }, recent: false }
}
