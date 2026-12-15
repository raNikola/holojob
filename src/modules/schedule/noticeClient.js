import { useEffect, useSyncExternalStore } from 'react'

/**
 * The in-app notice for problem scheduled runs. The server decides what is new (a marker in its runtime state, the same on every device); this module only asks
 * and shows. Status and counts, nothing else. Nothing is kept in the browser.
 */

const EMPTY = Object.freeze({ count: 0, failed: 0, partial: 0, skipped: 0 })
let current = EMPTY
const listeners = new Set()

function set(next) {
  if (next.count === current.count && next.failed === current.failed && next.partial === current.partial && next.skipped === current.skipped) return
  current = next
  listeners.forEach((listener) => listener())
}

export const getNotice = () => current

/** Asks the server for the counts since the owner last opened Activity. Any failure leaves what is shown as it was. */
export async function refreshNotice(fetchFn = globalThis.fetch) {
  try {
    const res = await fetchFn('/api/schedules/notice')
    const data = await res.json().catch(() => null)
    if (res.ok && data?.ok && Number.isInteger(data.count)) set({ count: data.count, failed: data.failed ?? 0, partial: data.partial ?? 0, skipped: data.skipped ?? 0 })
  } catch { /* offline or restarting: the notice stays as it was */ }
}

/** The owner opened Activity: the server moves the marker to now, and the notice goes at once. */
export async function markNoticeSeen(fetchFn = globalThis.fetch) {
  set(EMPTY)
  try {
    await fetchFn('/api/schedules/notice/seen', { method: 'POST' })
  } catch { /* the next look asks the server again */ }
}

/** The words of the notice: "2 scheduled runs need a look (1 failed, 1 skipped)". */
export function noticeText(notice) {
  if (!notice.count) return ''
  const parts = [['failed', notice.failed], ['partial', notice.partial], ['skipped', notice.skipped]].filter(([, n]) => n > 0).map(([word, n]) => `${n} ${word}`)
  return `${notice.count} scheduled ${notice.count === 1 ? 'run needs' : 'runs need'} a look (${parts.join(', ')})`
}

/** The current notice, read once when the app opens and again whenever the tab comes back to the front. No timer. */
export function useScheduleNotice({ fetchFn } = {}) {
  useEffect(() => {
    refreshNotice(fetchFn)
    const onVisible = () => { if (document.visibilityState === 'visible') refreshNotice(fetchFn) }
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [fetchFn])
  return useSyncExternalStore((listener) => { listeners.add(listener); return () => listeners.delete(listener) }, getNotice, getNotice)
}

/** For the badges: the same number, without asking the server again. */
export function useNoticeCount() {
  return useSyncExternalStore((listener) => { listeners.add(listener); return () => listeners.delete(listener) }, () => current.count, () => 0)
}

export function resetNoticeForTests() {
  current = EMPTY
}
