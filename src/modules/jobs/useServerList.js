import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { createServerListLoader, extraKey, queryKey } from './serverList.js'

import { getListChangeWait } from './serverListSwitch.js'

/**
 * The server's list for the Jobs screen: `{ status, rows, total, nextOffset, counts, meta, error, notice, loadingMore, refreshing, more, reload, refresh, ids, clearNotice }`.
 * `request` is `{ stored, mode, filters, classes, recent, sort, today }`; the loader asks again when the query or the browser's own rows change, and only then.
 * `enabled: false` (no API, demo data) never asks. `loader` is for the tests.
 */
export function useServerList({ enabled, request, loader: given }) {
  const loader = useMemo(() => given ?? createServerListLoader({ debounceMs: getListChangeWait() }), [given])
  const state = useSyncExternalStore(loader.subscribe, loader.getState, loader.getState)
  const queryId = request ? queryKey(request) : null
  const extraId = request ? extraKey(request) : null
  useEffect(() => {
    if (enabled && request) loader.setRequest(request)
    // the request is read when its query or its browser rows changed, which is what the two keys say
  }, [enabled, loader, queryId, extraId]) // eslint-disable-line react-hooks/exhaustive-deps
  return { ...state, more: loader.more, reload: loader.reload, refresh: loader.refresh, ids: loader.ids, invalidate: loader.invalidate, clearNotice: loader.clearNotice }
}
