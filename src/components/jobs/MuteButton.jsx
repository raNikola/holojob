import { useEffect, useSyncExternalStore } from 'react'
import { BellOff } from 'lucide-react'
import { canMute, getMutes, isMuted, keyOf, muteCompany, refreshMutes, subscribe, unmuteCompany } from '../../modules/mutes/mutesStore'

/** Mute or unmute the company named next to it. A muted company's ads leave the Active list and the paid steps, except the ones you saved, applied to or kept; nothing is deleted
 *  and no ad's status changes. Unmute brings everything back. */
export default function MuteButton({ company, className = '' }) {
  const state = useSyncExternalStore(subscribe, getMutes, getMutes)
  useEffect(() => {
    if (getMutes().status === 'idle') refreshMutes()
  }, [])
  const name = String(company || '').trim()
  if (!name || !canMute(name)) return null
  const muted = state.status === 'ready' && isMuted(name)
  const label = muted ? `Unmute ${name}` : `Mute ${name}: its ads leave your list and are never sent to a paid step (saved, applied and kept ads stay)`
  return (
    <button
      type="button"
      aria-pressed={muted}
      aria-label={label}
      title={state.status === 'error' ? 'The muted companies could not be read' : label}
      disabled={state.status !== 'ready'}
      onClick={(e) => {
        e.stopPropagation()
        if (muted) unmuteCompany(keyOf(name))
        else muteCompany(name)
      }}
      className={`inline-flex align-middle text-stone-400 hover:text-red-500 disabled:opacity-40 ${muted ? 'text-red-500' : ''} ${className}`}
    >
      <BellOff className="h-4 w-4" aria-hidden="true" />
    </button>
  )
}
