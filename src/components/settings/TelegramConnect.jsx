import { useCallback, useEffect, useRef, useState } from 'react'
import { Loader2 } from 'lucide-react'
import Button from '../ui/Button'
import Input from '../ui/Input'
import { HelpPanel, HelpToggle } from './SecretHelp'
import { cancelPairing, confirmPairing, fetchPairing, startPairing } from '../../modules/telegram/telegramClient'

export const POLL_MS = 2000

const BOX = 'space-y-3 rounded-lg border border-stone-200 p-4 dark:border-stone-800'
const TITLE = 'text-sm font-medium text-stone-800 dark:text-stone-100'
const clockText = (seconds) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`

/**
 * The connection flow (docs/plans/secrets-screen.md). `reuseToken` skips the token step (Change chat). `helpOpen` / `onToggleHelp`
 * keep one instruction panel open on the whole card. The typed token lives only in the field, until Continue.
 */
export default function TelegramConnect({ reuseToken = false, onDone, onCancel, helpOpen, onToggleHelp }) {
  const [token, setToken] = useState('')
  const [pairing, setPairing] = useState(null) // the answer of start()
  const [state, setState] = useState(null) // the latest status
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const [copied, setCopied] = useState(false)
  const openSession = useRef(null) // cancelled when the flow is left unfinished

  const start = useCallback(async (body) => {
    setBusy(true)
    setError(null)
    const result = await startPairing(body)
    setBusy(false)
    if (!result.ok) return setError(result.error)
    openSession.current = result.data.sessionId
    setToken('')
    setPairing(result.data)
    setState({ state: 'waiting', remainingSeconds: result.data.remainingSeconds })
    setCopied(false)
  }, [])

  const asked = useRef(false)
  useEffect(() => {
    if (!reuseToken || asked.current) return
    asked.current = true
    start({ reuseToken: true })
  }, [reuseToken, start])

  useEffect(() => () => { if (openSession.current) cancelPairing(openSession.current) }, [])

  const waiting = state?.state === 'waiting'
  useEffect(() => {
    if (!pairing || !waiting) return undefined
    const timer = setInterval(async () => {
      const result = await fetchPairing(pairing.sessionId)
      if (result.ok) setState(result.data) // a failed look is tried again at the next tick
    }, POLL_MS)
    return () => clearInterval(timer)
  }, [pairing, waiting])

  const cancel = async () => {
    if (openSession.current) await cancelPairing(openSession.current)
    const cancelled = Boolean(openSession.current)
    openSession.current = null
    onCancel(cancelled)
  }

  const confirm = async () => {
    setBusy(true)
    setError(null)
    const result = await confirmPairing(pairing.sessionId)
    setBusy(false)
    if (!result.ok) return setError(result.error)
    openSession.current = null
    onDone(result.data.message)
  }

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(pairing.command)
      setCopied(true)
    } catch {
      setError(`Copy this and send it to your bot: ${pairing.command}`)
    }
  }

  const problem = error ?? (state && !['waiting', 'found'].includes(state.state) ? state.message : null)
  const stopped = Boolean(pairing) && !['waiting', 'found'].includes(state?.state)

  if (!pairing) {
    return (
      <form className={BOX} autoComplete="off" onSubmit={(e) => { e.preventDefault(); start({ botToken: token }) }}>
        <p className={TITLE}>Connect Telegram</p>
        {!reuseToken && <Input label="Bot token" type="password" value={token} onChange={(e) => setToken(e.target.value)} autoComplete="off" spellCheck={false} />}
        <p className="text-xs"><HelpToggle label="How to create a Telegram bot" open={helpOpen} onToggle={onToggleHelp} /></p>
        {helpOpen && <HelpPanel id="telegram" />}
        {problem && <p role="alert" className="text-xs text-red-600 dark:text-red-400">{problem}</p>}
        <div className="flex gap-2">
          {!reuseToken && <Button type="submit" disabled={busy || !token}>{busy && <Loader2 className="h-4 w-4 animate-spin" />}Continue</Button>}
          <Button type="button" variant="ghost" onClick={cancel} disabled={busy}>Cancel</Button>
        </div>
      </form>
    )
  }

  return (
    <div className={BOX}>
      <p className={TITLE}>{state.state === 'found' ? 'Telegram chat found' : 'Connect your Telegram chat'}</p>
      <p className="text-xs text-stone-500">Bot: @{pairing.bot}</p>
      {waiting && (
        <>
          <p className="flex items-center gap-2 text-sm text-stone-700 dark:text-stone-300">
            <Loader2 className="h-4 w-4 animate-spin" /> Waiting for you to start the bot… ({clockText(state.remainingSeconds)})
          </p>
          {state.message && <p className="text-xs text-red-600 dark:text-red-400">{state.message}</p>}
          <div className="flex flex-wrap gap-2">
            <a className="inline-flex min-h-[44px] items-center rounded-lg bg-teal-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-teal-700" href={pairing.link} target="_blank" rel="noopener noreferrer">Open Telegram</a>
            <Button variant="secondary" onClick={copy}>{copied ? 'Copied' : 'Copy start command'}</Button>
            <Button variant="ghost" onClick={cancel}>Cancel</Button>
          </div>
        </>
      )}
      {state.state === 'found' && (
        <>
          <p className="text-sm text-stone-700 dark:text-stone-300">
            {state.destination.username ? `@${state.destination.username} · ` : ''}Chat {state.destination.chat}
          </p>
          <div className="flex gap-2">
            <Button onClick={confirm} disabled={busy}>Confirm connection</Button>
            <Button variant="ghost" onClick={cancel} disabled={busy}>Cancel</Button>
          </div>
        </>
      )}
      {problem && <p role="alert" className="text-xs text-red-600 dark:text-red-400">{problem}</p>}
      {stopped && (
        <div className="flex gap-2">
          <Button variant="secondary" onClick={() => { openSession.current = null; setPairing(null); setState(null); setError(null); if (reuseToken) start({ reuseToken: true }) }}>Start again</Button>
          <Button variant="ghost" onClick={cancel}>Close</Button>
        </div>
      )}
    </div>
  )
}
