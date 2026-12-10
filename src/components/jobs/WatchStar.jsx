import { useEffect, useSyncExternalStore } from 'react'
import { Star } from 'lucide-react'
import { canMute } from '../../modules/mutes/employerKey'
import { followCompany, getWatchlist, isWatched, keyOf, refreshWatchlist, subscribe, unfollowCompany } from '../../modules/watchlist/watchlistStore'

/** The star next to a company name: filled when the company is on the watchlist. One click follows or unfollows; the company's ads are searched on every Re-scrape. */
export default function WatchStar({ company, className = '' }) {
  const state = useSyncExternalStore(subscribe, getWatchlist, getWatchlist)
  useEffect(() => {
    if (getWatchlist().status === 'idle') refreshWatchlist()
  }, [])
  const name = String(company || '').trim()
  if (!name || !canMute(name)) return null // an ad with no employer ("Unknown") has no company to follow
  const watched = state.status === 'ready' && isWatched(name)
  const label = watched ? `Stop watching ${name}` : `Watch ${name}: its ads are searched on every Re-scrape`
  return (
    <button
      type="button"
      aria-pressed={watched}
      aria-label={label}
      title={state.status === 'error' ? 'The watchlist could not be read' : label}
      disabled={state.status !== 'ready'}
      onClick={(e) => {
        e.stopPropagation()
        if (watched) unfollowCompany(keyOf(name))
        else followCompany(name)
      }}
      className={`inline-flex align-middle text-stone-400 hover:text-amber-500 disabled:opacity-40 ${watched ? 'text-amber-500' : ''} ${className}`}
    >
      <Star className="h-4 w-4" fill={watched ? 'currentColor' : 'none'} aria-hidden="true" />
    </button>
  )
}
