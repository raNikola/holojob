// The Jobs list as the server pages it: what the screen holds in memory (docs/redesign/JOBS_LIST_SERVER_PLAN.md, P3).
//
// A loader, like `useAllAds`'s: plain state, `subscribe`, no React, so it is tested alone. The screen gives it the query (mode, filters, classes, recent, sort)
// and the browser's stored rows; it asks the server for the first page, pulls the next one on `more()`, and holds the pages in MEMORY ONLY. Nothing is written to
// browser storage and no ad that is only a server row is ever put into the browser's list.
//
// Rules it keeps:
//  - The page size is the server's (Settings `jobsPageSize`); this file has no number.
//  - A page carries the revision of the list it came from. If the data moved since, the server says so (`changed`), and the loader starts again from the first
//    page and says so in `notice`: a list is never cut or spliced from two states.
//  - A change of query makes a new list, but the rows of the old query stay on screen (`status: 'loading'` with rows held) until the new answer replaces them
//    wholesale (owner brief 2026-12-09: never a blank list; the screen dims them). An explicit `reload` drops them: that is a list read again from nothing. A change only in the browser's own rows (the owner set a status, or
//    worked on an ad) reloads in place: the rows stay on screen and are replaced by the same number of rows from the new state.
//  - A refusal (a request that is too large, a failure) never empties or shortens the list silently: the rows already loaded stay, `error` says what happened.
//  - A late answer to an old request is ignored, and the request itself is cancelled (an `AbortController` per read), so a burst of filter changes never leaves
//    the server working for answers nobody reads.
//  - A change of query waits a short moment (`debounceMs`) before it asks, so typing or ticking several filters in a row is one read, not one per change.
//  - The last few answers are kept in memory (`CACHE_SIZE`, by query and browser rows). Coming back to a query shown a moment ago (Active -> History -> Active)
//    shows its held answer at once and reads it again in the background (stale-while-revalidate). The cache is dropped when something may have changed the data:
//    `refresh` and `reload` (an import, saved Settings, a row's new status all call one of them), and a change of the browser's own rows.
import { selectExtraRows } from './extraRows.js'
import { buildListBody, fetchListPage } from './jobListClient.js'
import { pickFilters } from './listFilters.js'
import { normalizeTerms } from './jobFilters.js'

const IDLE = {
  status: 'idle', // idle | loading | ready | error
  rows: [], total: 0, limit: null, activeWindowDays: null, fitView: null, nextOffset: null, revision: null, counts: null, meta: null, extra: null,
  loadingMore: false, refreshing: false, stale: false, error: null, notice: null, // stale: the rows held are those of the query before this one
}

/** What makes two requests the same list: the query, not the browser's own rows. */
export const queryKey = (request) => JSON.stringify([request.mode, pickFilters(request.filters), [...(request.classes ?? [])].sort(), Boolean(request.recent), request.sort?.key ?? null, request.sort?.dir ?? null])

/** What makes the browser's own rows the same: what would be sent for them. */
export const extraKey = (request) => JSON.stringify(selectExtraRows(request.stored ?? [], { withText: normalizeTerms(request.filters?.searchText).length > 0 }))

export const CACHE_SIZE = 6

export function createServerListLoader({ fetchFn, debounceMs = 0 } = {}) {
  let state = IDLE
  let request = null
  let key = null
  let extra = null
  let latest = 0
  let controller = null
  let wait = null // { timer, done }: a changed query waiting to ask
  const cache = new Map() // `${queryKey}|${extraKey}` -> the answer held, newest last
  const listeners = new Set()
  const set = (next) => {
    state = next
    listeners.forEach((listener) => listener())
  }
  const ask = (offset, revision, signal) => fetchListPage(buildListBody({ ...request, offset, revision }), fetchFn ?? globalThis.fetch, signal)
  const cacheKey = () => `${key}|${extra}`
  const remember = (snapshot) => {
    const at = cacheKey()
    cache.delete(at)
    cache.set(at, snapshot)
    while (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value)
  }
  const cancelWait = () => {
    if (!wait) return
    clearTimeout(wait.timer)
    wait.done()
    wait = null
  }
  const abortCurrent = () => {
    controller?.abort()
    controller = null
  }

  const failure = (answer, mine) => {
    if (mine !== latest || answer.aborted) return
    // The rows of an older query are not this query's list: they are dropped, never shown as if they were.
    if (state.stale) return set({ ...IDLE, status: 'error', notice: state.notice, error: { message: answer.message, tooLarge: Boolean(answer.tooLarge), rowCount: answer.rowCount ?? null } })
    set({ ...state, status: state.rows.length ? 'ready' : 'error', loadingMore: false, refreshing: false, error: { message: answer.message, tooLarge: Boolean(answer.tooLarge), rowCount: answer.rowCount ?? null } })
  }

  /** The first page (and, when `through` is given, the pages after it until that many rows are held): a new list, or the same one made again. */
  async function load({ through = 0, keep = false, fresh = false, restart = false } = {}) {
    cancelWait()
    abortCurrent()
    const mine = ++latest
    const { signal } = (controller = new AbortController())
    if (keep) set({ ...state, refreshing: true, error: null })
    else if (restart) set({ ...state, status: 'loading', stale: state.rows.length > 0, error: null })
    else if (fresh || !state.rows.length) set({ ...IDLE, status: 'loading', notice: state.notice })
    else set({ ...state, status: 'loading', stale: true, loadingMore: false, refreshing: false, error: null }) // a new query: the old rows stay until the answer
    let rows = []
    let first = null
    let revision = null
    let offset = 0
    for (;;) {
      const answer = await ask(offset, revision, signal)
      if (mine !== latest) return
      if (!answer.ok) return failure(answer, mine)
      if (answer.changed) { // the list moved under a multi-page read: start again from the first page
        first = null
        rows = []
        revision = null
        offset = 0
        continue
      }
      first ??= answer.page
      revision = first.revision
      rows = rows.concat(answer.page.rows)
      offset = answer.page.nextOffset ?? null
      if (offset === null || rows.length >= through) {
        const next = {
          status: 'ready', rows, total: first.total, limit: first.limit, activeWindowDays: first.activeWindowDays ?? null, fitView: first.fitView ?? null, nextOffset: offset, revision, counts: first.counts, meta: first.meta ?? null, extra: first.extra ?? null,
          loadingMore: false, refreshing: false, stale: false, error: null, notice: state.notice,
        }
        set(next)
        remember(next)
        return
      }
    }
  }

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },

    /**
     * Gives the loader the query and the browser's rows. A new query makes a new list (its held answer shown at once when there is one, then read again; otherwise the old
     * rows stay dimmed and the read waits `debounceMs` so a quick run of changes is one read), new rows of the owner's reload in place, and the same request does nothing.
     */
    setRequest(next) {
      const nextKey = queryKey(next)
      const nextExtra = extraKey(next)
      const sameQuery = key === nextKey
      const sameExtra = extra === nextExtra
      request = next
      key = nextKey
      extra = nextExtra
      if (sameQuery && sameExtra) return Promise.resolve()
      if (!sameExtra) cache.clear() // the owner worked on a row: nothing held is the list as it is now
      if (sameQuery && state.status === 'ready') return load({ through: state.rows.length, keep: true })
      const held = cache.get(cacheKey())
      if (held) { // stale-while-revalidate: what was shown for this query is shown now, and read again behind it
        cancelWait()
        abortCurrent()
        latest += 1
        set({ ...held, notice: state.notice, refreshing: false, loadingMore: false, error: null, stale: false })
        return load({ through: held.rows.length, keep: true })
      }
      if (!debounceMs || state.status === 'idle') return load()
      // A short wait: the rows of the old query stay on screen, dimmed, and a read in flight for a query nobody wants any more is cancelled.
      cancelWait()
      abortCurrent()
      latest += 1
      set(state.rows.length ? { ...state, status: 'loading', stale: true, loadingMore: false, refreshing: false, error: null } : { ...IDLE, status: 'loading', notice: state.notice })
      return new Promise((resolve) => {
        const done = () => resolve()
        wait = { done, timer: setTimeout(() => { wait = null; load({ restart: true }).then(done, done) }, debounceMs) }
      })
    },

    /** The next page, from where the held rows end. If the list moved meanwhile it starts again from the first page and says so. */
    async more() {
      if (state.status !== 'ready' || state.loadingMore || state.nextOffset === null || !request) return
      abortCurrent()
      const mine = ++latest
      const { signal } = (controller = new AbortController())
      set({ ...state, loadingMore: true, error: null })
      const answer = await ask(state.nextOffset, state.revision, signal)
      if (mine !== latest) return
      if (!answer.ok) return failure(answer, mine)
      if (answer.changed) {
        set({ ...state, notice: 'The list changed while you were looking at it, so it was loaded again from the start.' })
        return load()
      }
      const rows = state.rows.concat(answer.page.rows)
      const next = { ...state, rows, total: answer.page.total, nextOffset: answer.page.nextOffset, loadingMore: false, error: null }
      set(next)
      remember(next)
    },

    /** Forgets the held answers (not the list on screen): something that may have changed the data happened, such as an application or a status written elsewhere. */
    invalidate() {
      cache.clear()
    },

    /** The same list made again where it stands: the rows stay on screen and the same number is loaded again (after something that changed the server's data). */
    refresh() {
      if (!request) return Promise.resolve()
      cache.clear() // the data moved (an import, saved Settings, a row's new status): no held answer is the list now
      return state.status === 'ready' ? load({ through: state.rows.length, keep: true }) : load()
    },

    /** Loads the list again from the first page, as it is now. */
    reload() {
      if (!request) return Promise.resolve()
      cache.clear()
      return load({ fresh: true })
    },

    /** Every matching ad (for select-all across pages): `{ ids, selectableIds, keys }` (`keys`: the match key of each selectable ad), or `{ error }`. */
    async ids() {
      if (!request) return { error: 'No list is loaded.' }
      const answer = await fetchListPage(buildListBody({ ...request, ids: true }), fetchFn ?? globalThis.fetch)
      if (!answer.ok) return { error: answer.message }
      return answer.changed ? { error: 'The list changed. Load it again, then select.' } : { ids: answer.page.ids, selectableIds: answer.page.selectableIds, keys: answer.page.keys ?? {} }
    },

    clearNotice() {
      if (state.notice) set({ ...state, notice: null })
    },
  }
}
