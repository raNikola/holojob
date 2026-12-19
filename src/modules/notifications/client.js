/** Browser side of the Notifications routes (scripts/notifications-handler.js), and the one hand-over from the Jobs screen. The browser keeps nothing. */

import { openSettings } from '../appNavigation'

async function call(path, method, body, fetchImpl = globalThis.fetch) {
  try {
    const res = await fetchImpl(path, { method, ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}) })
    const data = await res.json().catch(() => ({}))
    return { ok: res.ok, data }
  } catch (e) {
    return { ok: false, data: { error: e.message } }
  }
}

export const fetchNotifications = (fetchImpl) => call('/api/notifications', 'GET', null, fetchImpl)
export const saveNotifications = (config, fetchImpl) => call('/api/notifications', 'PUT', config, fetchImpl)
export const previewMatches = (query, fetchImpl) => call('/api/notifications/preview', 'POST', { query }, fetchImpl)
export const sendTest = (channel, fetchImpl) => call('/api/notifications/test', 'POST', { channel }, fetchImpl)
/** The filter panel's option lists for a mode: the list's own, with no rows. */
export const fetchFacets = (mode, fetchImpl) => call('/api/jobs/list', 'POST', { mode, filters: {}, countsOnly: true }, fetchImpl)

let handedOver = null
/** "Create notification" on the Jobs screen: the filters as they are sent to the list, then Settings, Notifications. */
export function createFromFilters(query) {
  handedOver = query
  openSettings('notifications')
}
export const handedOverQuery = () => handedOver
export const clearHandedOver = () => { handedOver = null }
