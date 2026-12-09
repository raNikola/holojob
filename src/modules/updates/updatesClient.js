/**
 * Settings > System > Updates on the server (scripts/update-check.js). The browser holds no copy: settings, the last result and the
 * time of the last check live in data/config/update-check.json. Only public package names ever leave the server.
 */

async function call(fetchImpl, path, init) {
  try {
    const res = await fetchImpl(path, init)
    const data = await res.json().catch(() => ({}))
    return { ok: res.ok, status: res.status, data }
  } catch (e) {
    return { ok: false, status: 0, data: { error: e.message } }
  }
}

const json = (method, body) => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}) })

export const fetchUpdates = (fetchImpl = globalThis.fetch) => call(fetchImpl, '/api/updates')
/** The on-load call: the server starts an automatic check in the background when one is due, and answers at once. */
export const tickUpdates = (fetchImpl = globalThis.fetch) => call(fetchImpl, '/api/updates/tick', json('POST'))
/** A manual check; answers when it is done. 502 (state unchanged) when a registry could not be reached. */
export const checkUpdatesNow = (fetchImpl = globalThis.fetch) => call(fetchImpl, '/api/updates/check', json('POST'))
export const saveUpdateSettings = (settings, fetchImpl = globalThis.fetch) => call(fetchImpl, '/api/updates/settings', json('PUT', settings))
export const markUpdatesSeen = (fetchImpl = globalThis.fetch) => call(fetchImpl, '/api/updates/seen', json('POST'))

/** The toast for a state with newer packages that was not announced yet; null otherwise. */
export function updateToast(state) {
  if (!state?.unseenNewer || !(state.newerCount > 0)) return null
  const n = state.newerCount
  return {
    kind: 'warn', key: 'updates-available', autoHideMs: 15_000,
    title: 'Updates available',
    item: `${n} package${n === 1 ? '' : 's'} ${n === 1 ? 'has' : 'have'} a newer version`,
    detail: 'Settings > System > Updates',
  }
}
