import { useEffect } from 'react'
import { useToast } from '../../context/ToastContext'
import { fetchUpdates, markUpdatesSeen, tickUpdates, updateToast } from '../../modules/updates/updatesClient'

const POLL_MS = 3000
const POLL_MAX = 20

/**
 * Once per app load: asks the server to start an automatic dependency check if one is due (never waiting for it), follows it for a
 * minute, and raises one toast when the result has newer packages that were not announced yet. Renders nothing; any failure is silent.
 */
export default function UpdateNotice() {
  const { toast } = useToast()
  useEffect(() => {
    let cancelled = false
    let timer = null
    const announce = (state) => {
      const opts = updateToast(state)
      if (!opts || cancelled) return
      toast(opts)
      markUpdatesSeen()
    }
    const follow = async (left) => {
      const { ok, data } = await fetchUpdates()
      if (cancelled || !ok) return
      if (data.checking && left > 0) timer = setTimeout(() => follow(left - 1), POLL_MS)
      else announce(data)
    }
    tickUpdates().then(({ ok, data }) => {
      if (cancelled || !ok) return
      if (data.checking) timer = setTimeout(() => follow(POLL_MAX), POLL_MS)
      else announce(data)
    })
    return () => { cancelled = true; clearTimeout(timer) }
  }, [toast])
  return null
}
