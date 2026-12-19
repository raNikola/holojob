import { useCallback, useEffect, useState } from 'react'
import { Loader2 } from 'lucide-react'
import Card from '../ui/Card'
import Button from '../ui/Button'
import Input from '../ui/Input'
import Alert from '../ui/Alert'
import SelectField from '../ui/SelectField'
import { PROVIDER_DEFAULTS, maskApiKey, readLegacyAiKey, clearLegacyAiKey } from '../../modules/ai/aiSettings'
import {
  KEYED_AI_PROVIDERS,
  deleteAiSecret,
  deleteLinkedInSecret,
  deleteTelegramSecret,
  fetchSecretsStatus,
  moveLegacyKeyToServer,
  putAiSecret,
  putLinkedInSecret,
} from '../../modules/ai/secretsClient'
import { fetchAiSelection } from '../../modules/ai/aiSelectionClient'
import { linkedInRiskConfirmed } from '../../modules/outreach/linkedinConsent'
import { clearLegacyLinkedInCookie, moveLegacyLinkedInToServer, readLegacyLinkedInCookie } from '../../modules/outreach/linkedinCookie'
import { Notify } from '../../context/ToastContext'
import { INSTRUCTIONS, PROVIDER_NAMES } from '../../modules/secrets/instructions'
import { fetchTelegramBot, sendTelegramTest } from '../../modules/telegram/telegramClient'
import { TELEGRAM_TEXTS } from '../../modules/telegram/texts'
import { HelpPanel, HelpToggle } from './SecretHelp'
import TelegramConnect from './TelegramConnect'

/** claude and gemini use fixed endpoints in their providers, so a base URL would do nothing for them. */
const TAKES_BASE_URL = new Set(['openai', 'openrouter'])

function describeRow(entry) {
  if (!entry?.set) return 'Not set'
  const where = entry.source === 'env' ? '.env' : 'Settings'
  return `Set …${entry.last4} · source: ${where}${entry.baseUrl ? ` · base URL: ${entry.baseUrl}` : ''}`
}

const ROW = 'flex flex-wrap items-center justify-between gap-2 py-3'
const NAME = 'text-sm font-medium text-stone-800 dark:text-stone-100'
const FORM = 'mb-3 space-y-3 rounded-lg border border-stone-200 p-4 dark:border-stone-800'

/** The default provider for moving a browser key: the saved one when it takes a key, else none (the owner picks). */
function legacyDefaults(legacy) {
  const provider = KEYED_AI_PROVIDERS.includes(legacy?.provider) ? legacy.provider : ''
  const base = provider ? legacy.baseUrl : ''
  return { provider, baseUrl: base && base !== PROVIDER_DEFAULTS[provider]?.baseUrl ? base : '' }
}

export default function SecretsPanel() {
  const [status, setStatus] = useState(null)
  const [loadError, setLoadError] = useState(null)
  const [editing, setEditing] = useState(null) // { provider, key, baseUrl }
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState(null)
  const [error, setError] = useState(null)
  const [legacy, setLegacy] = useState(() => readLegacyAiKey())
  const [selectedProvider, setSelectedProvider] = useState(null) // the server's AI provider selection, for display and as the move's default
  const [linkedin, setLinkedin] = useState(null)
  const [telegram, setTelegram] = useState(null)
  const [botName, setBotName] = useState(null) // the connected bot's @username
  const [telegramPanel, setTelegramPanel] = useState(null) // 'connect' | 'manage' | 'chat', or null
  const [help, setHelp] = useState(null) // '<entry>:row' or '<entry>:form': one instruction panel at a time
  const toggleHelp = (key) => setHelp((open) => (open === key ? null : key))
  const [editingLinkedIn, setEditingLinkedIn] = useState(null) // the typed cookie, or null when the form is closed
  const [riskAccepted, setRiskAccepted] = useState(false)
  const [riskTyped, setRiskTyped] = useState('')
  const [legacyLinkedIn, setLegacyLinkedIn] = useState(() => readLegacyLinkedInCookie())
  const [moveTo, setMoveTo] = useState(() => legacyDefaults(readLegacyAiKey()))

  const refresh = useCallback(async () => {
    const result = await fetchSecretsStatus()
    if (result.ok) {
      setStatus(result.data.ai)
      setLinkedin(result.data.linkedin || { set: false })
      setTelegram(result.data.telegram || { set: false })
      setLoadError(result.data.unreadable ? 'The secret store file cannot be read. Nothing was changed.' : null)
    } else {
      setLoadError(result.error)
    }
  }, [])

  useEffect(() => { refresh() }, [refresh])

  const connected = Boolean(telegram?.set)
  useEffect(() => {
    if (!connected) return
    fetchTelegramBot().then((r) => setBotName(r.ok ? r.data.username : null))
  }, [connected, telegram?.tokenLast4])

  useEffect(() => {
    fetchAiSelection().then((r) => {
      const provider = r.ok ? r.data.selection?.provider ?? null : null
      setSelectedProvider(provider)
      // The settings move may already have removed the provider from the browser copy of the key.
      if (KEYED_AI_PROVIDERS.includes(provider)) setMoveTo((m) => (m.provider ? m : { ...m, provider }))
    })
  }, [])

  const startEdit = (provider) => {
    setMessage(null)
    setError(null)
    setEditing({ provider, key: '', baseUrl: status?.[provider]?.baseUrl || '' })
  }

  const handleRemoveTelegram = async () => {
    if (!window.confirm('Remove the stored Telegram bot token and chat id from the server?')) return
    setBusy(true)
    const result = await deleteTelegramSecret()
    setBusy(false)
    if (!result.ok) setError(result.error)
    else {
      setMessage('Telegram: removed. Your notifications are kept; they are not delivered until Telegram is connected again.')
      setTelegramPanel(null)
      setBotName(null)
    }
    refresh()
  }

  const handleTest = async () => {
    setBusy(true)
    setMessage(null)
    setError(null)
    const result = await sendTelegramTest()
    setBusy(false)
    if (result.ok && result.data.ok) setMessage('Telegram: test message sent.')
    else setError(TELEGRAM_TEXTS.test)
  }

  const telegramDone = (text) => {
    setTelegramPanel(null)
    setMessage(text)
    refresh()
  }
  const telegramCancelled = (hadPairing) => {
    setTelegramPanel(null)
    if (hadPairing) setMessage(TELEGRAM_TEXTS.cancelled)
  }
  const openTelegram = (panel) => {
    setMessage(null)
    setError(null)
    setTelegramPanel(panel)
  }

  const handleSave = async () => {
    setBusy(true)
    setError(null)
    const result = await putAiSecret(editing.provider, { key: editing.key, baseUrl: editing.baseUrl.trim() })
    setBusy(false)
    if (!result.ok) {
      setError(`Could not save the API key. Please try again. (${result.error})`)
      return
    }
    setEditing(null) // the typed key is dropped with the form state
    setMessage('API key saved.')
    refresh()
  }

  const handleRemove = async (provider) => {
    if (!window.confirm(`Remove the stored ${provider} key from the server?`)) return
    setBusy(true)
    const result = await deleteAiSecret(provider)
    setBusy(false)
    if (!result.ok) setError(result.error)
    else setMessage(`${provider}: stored key removed.`)
    refresh()
  }

  const handleMove = async () => {
    // Another browser profile may hold an older key than the one now on the server (after a rotation).
    const onServer = status?.[moveTo.provider]
    if (onServer?.source === 'store') {
      const here = legacy.apiKey.trim().slice(-4)
      if (onServer.last4 === here) {
        setError(`The server already holds this key (…${here}). Use "Remove from this browser without moving".`)
        return
      }
      if (!window.confirm(`The server already holds a ${moveTo.provider} key ending …${onServer.last4}. This browser's key ends …${here}. Replace the server's key with this browser's?`)) return
    }
    setBusy(true)
    setError(null)
    setMessage(null)
    const result = await moveLegacyKeyToServer({ provider: moveTo.provider, baseUrl: moveTo.baseUrl.trim() })
    setBusy(false)
    if (!result.ok) {
      setError(result.error)
      if (result.onServer) setLegacy(readLegacyAiKey())
    } else {
      setLegacy(null)
      setMessage('Moved. The key is on the server and removed from this browser. Rotate it at the provider now (see the checklist in docs/redesign/BROWSER_STORAGE_POLICY.md, section 4).')
    }
    refresh()
  }

  const handleDiscard = () => {
    if (!window.confirm('Remove the key from this browser without moving it to the server?')) return
    if (clearLegacyAiKey()) {
      setLegacy(null)
      setMessage('The key was removed from this browser.')
    } else {
      setError('The key could not be removed from this browser.')
    }
  }

  const handleSaveLinkedIn = async () => {
    if (!linkedInRiskConfirmed({ accepted: riskAccepted, typed: riskTyped })) return
    setBusy(true)
    setError(null)
    const result = await putLinkedInSecret(editingLinkedIn)
    setBusy(false)
    if (!result.ok) {
      setError(`Could not save the cookie. Please try again. (${result.error})`)
      return
    }
    setEditingLinkedIn(null) // the typed cookie is dropped with the form state
    setRiskAccepted(false)
    setRiskTyped('')
    setMessage('Cookie saved.')
    refresh()
  }

  const handleRemoveLinkedIn = async () => {
    if (!window.confirm('Remove the stored LinkedIn cookie from the server?')) return
    setBusy(true)
    const result = await deleteLinkedInSecret()
    setBusy(false)
    if (!result.ok) setError(result.error)
    else setMessage('LinkedIn: stored cookie removed.')
    refresh()
  }

  const handleMoveLinkedIn = async () => {
    // Ask before replacing a cookie the server already holds; the same cookie needs no move.
    if (linkedin?.source === 'store') {
      const here = legacyLinkedIn.trim().slice(-4)
      if (linkedin.last4 === here) {
        setError(`The server already holds this cookie (…${here}). Use "Remove from this browser without moving".`)
        return
      }
      if (!window.confirm(`The server already holds a LinkedIn cookie ending …${linkedin.last4}. This browser's cookie ends …${here}. Replace the server's cookie with this browser's?`)) return
    }
    setBusy(true)
    setError(null)
    setMessage(null)
    const result = await moveLegacyLinkedInToServer()
    setBusy(false)
    if (!result.ok) {
      setError(result.error)
      if (result.onServer) setLegacyLinkedIn(readLegacyLinkedInCookie())
    } else {
      setLegacyLinkedIn(null)
      setMessage('Moved. The LinkedIn cookie is on the server and removed from this browser. Rotate it now: sign out of LinkedIn everywhere, sign in again, and set the new cookie (see the checklist in docs/redesign/BROWSER_STORAGE_POLICY.md, section 4).')
    }
    refresh()
  }

  const handleDiscardLinkedIn = () => {
    if (!window.confirm('Remove the LinkedIn cookie from this browser without moving it to the server?')) return
    if (clearLegacyLinkedInCookie()) {
      setLegacyLinkedIn(null)
      setMessage('The LinkedIn cookie was removed from this browser.')
    } else {
      setError('The LinkedIn cookie could not be removed from this browser.')
    }
  }

  // The status line of a row, with the link that opens its instructions: the closed screen is no taller for it.
  const statusLine = (id, text) => (
    <p className="text-xs text-stone-500">{text} · <HelpToggle label={INSTRUCTIONS[id].linkLabel} open={help === `${id}:row`} onToggle={() => toggleHelp(`${id}:row`)} /></p>
  )
  const formHelp = (id) => (
    <>
      <p className="text-xs"><HelpToggle label={INSTRUCTIONS[id].linkLabel} open={help === `${id}:form`} onToggle={() => toggleHelp(`${id}:form`)} /></p>
      {help === `${id}:form` && <HelpPanel id={id} />}
    </>
  )

  return (
    <Card
      title="Privacy: secrets and keys"
      description="AI provider keys, the LinkedIn cookie and the Telegram bot token live on the server only (data/secrets/). This screen shows whether a key is set and its last 4 characters; it can never show the key."
    >
      <div className="space-y-4">
        <Notify when={message} token={message} kind="activated" title="Secret store">{message}</Notify>
        <Notify when={error} kind="failed" title="Secret store action failed">{error}</Notify>
        {loadError && <Alert variant="error" title="Secret store">{loadError}</Alert>}

        {legacy && (
          <Alert variant="info" title="A key is stored in this browser">
            <p className="mb-3">
              An older version saved the key ({maskApiKey(legacy.apiKey)}) here, in plain text. Move it to the server;
              it is removed from this browser only after the server confirms it.
            </p>
            <div className="grid gap-3 sm:grid-cols-2">
              <SelectField
                label="This key is for"
                value={moveTo.provider}
                onChange={(provider) => setMoveTo({ ...moveTo, provider })}
                options={KEYED_AI_PROVIDERS}
              />
              {TAKES_BASE_URL.has(moveTo.provider) && <Input
                label="Base URL (only if not the provider's own)"
                value={moveTo.baseUrl}
                onChange={(e) => setMoveTo({ ...moveTo, baseUrl: e.target.value })}
                placeholder={PROVIDER_DEFAULTS[moveTo.provider]?.baseUrl || ''}
                autoComplete="off"
              />}
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              <Button onClick={handleMove} disabled={busy || !moveTo.provider}>
                {busy && <Loader2 className="h-4 w-4 animate-spin" />}
                Move to server
              </Button>
              <Button variant="ghost" onClick={handleDiscard} disabled={busy}>Remove from this browser without moving</Button>
            </div>
          </Alert>
        )}

        {legacyLinkedIn && (
          <Alert variant="info" title="A LinkedIn cookie is stored in this browser">
            <p className="mb-3">
              An older version saved the <code>li_at</code> cookie ({maskApiKey(legacyLinkedIn)}) here, in plain text. Move it to the
              server; it is removed from this browser only after the server confirms it.
            </p>
            <div className="flex flex-wrap gap-2">
              <Button onClick={handleMoveLinkedIn} disabled={busy}>
                {busy && <Loader2 className="h-4 w-4 animate-spin" />}
                Move LinkedIn cookie to server
              </Button>
              <Button variant="ghost" onClick={handleDiscardLinkedIn} disabled={busy}>Remove from this browser without moving</Button>
            </div>
          </Alert>
        )}

        {!status && !loadError && (
          <p className="flex items-center gap-2 text-sm text-stone-500"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</p>
        )}

        {status && telegram && linkedin && (
          <ul className="divide-y divide-stone-200 dark:divide-stone-800">
            {KEYED_AI_PROVIDERS.map((provider) => {
              const entry = status[provider]
              const name = PROVIDER_NAMES[provider]
              return (
                <li key={provider} data-secret={provider}>
                  <div className={ROW}>
                    <div>
                      <p className={NAME}>{name}</p>
                      {statusLine(provider, describeRow(entry))}
                    </div>
                    <div className="flex gap-2">
                      <Button variant="secondary" onClick={() => startEdit(provider)} disabled={busy}>
                        {entry?.set ? 'Replace' : 'Set key'}
                      </Button>
                      {entry?.source === 'store' && (
                        <Button variant="ghost" onClick={() => handleRemove(provider)} disabled={busy}>Remove</Button>
                      )}
                    </div>
                  </div>
                  {help === `${provider}:row` && <div className="pb-3"><HelpPanel id={provider} /></div>}
                  {editing?.provider === provider && (
                    <form className={FORM} autoComplete="off" onSubmit={(e) => { e.preventDefault(); handleSave() }}>
                      <p className={NAME}>Set {name} API key</p>
                      <Input
                        label="API key"
                        placeholder="Paste your API key"
                        type="password"
                        value={editing.key}
                        onChange={(e) => setEditing({ ...editing, key: e.target.value })}
                        autoComplete="off"
                        spellCheck={false}
                      />
                      {TAKES_BASE_URL.has(provider) && (
                        <Input
                          label="Base URL (optional; the key is sent only there)"
                          value={editing.baseUrl}
                          onChange={(e) => setEditing({ ...editing, baseUrl: e.target.value })}
                          placeholder={PROVIDER_DEFAULTS[provider]?.baseUrl || ''}
                          autoComplete="off"
                        />
                      )}
                      {formHelp(provider)}
                      <div className="flex gap-2">
                        <Button type="submit" disabled={busy || !editing.key}>Save key</Button>
                        <Button type="button" variant="ghost" onClick={() => setEditing(null)} disabled={busy}>Cancel</Button>
                      </div>
                    </form>
                  )}
                </li>
              )
            })}

            <li data-secret="telegram">
              <div className={ROW}>
                <div>
                  <p className={NAME}>Telegram <span className="font-normal text-stone-500">(notifications)</span></p>
                  {telegram.set
                    ? (
                      <>
                        <p className="text-xs text-stone-500">Connected{botName ? ` · @${botName}` : ''}</p>
                        {statusLine('telegram', `Token ••••${telegram.tokenLast4} · Chat ••••${telegram.chatLast4}`)}
                      </>
                    )
                    : statusLine('telegram', 'Not set')}
                </div>
                <div className="flex gap-2">
                  <Button variant="secondary" onClick={() => openTelegram(telegram.set ? 'manage' : 'connect')} disabled={busy}>{telegram.set ? 'Manage' : 'Set up'}</Button>
                  {telegram.set && <Button variant="ghost" onClick={handleRemoveTelegram} disabled={busy}>Remove</Button>}
                </div>
              </div>
              {help === 'telegram:row' && <div className="pb-3"><HelpPanel id="telegram" /></div>}
              {telegramPanel === 'manage' && (
                <div className={`${FORM} flex flex-wrap gap-2 space-y-0`}>
                  <Button variant="secondary" onClick={() => openTelegram('chat')} disabled={busy}>Change chat</Button>
                  <Button variant="secondary" onClick={() => openTelegram('connect')} disabled={busy}>Replace bot token</Button>
                  <Button variant="secondary" onClick={handleTest} disabled={busy}>Send test</Button>
                  <Button variant="ghost" onClick={() => setTelegramPanel(null)} disabled={busy}>Close</Button>
                </div>
              )}
              {(telegramPanel === 'connect' || telegramPanel === 'chat') && (
                <div className="mb-3">
                  <TelegramConnect
                    key={telegramPanel}
                    reuseToken={telegramPanel === 'chat'}
                    onDone={telegramDone}
                    onCancel={telegramCancelled}
                    helpOpen={help === 'telegram:form'}
                    onToggleHelp={() => toggleHelp('telegram:form')}
                  />
                </div>
              )}
            </li>

            <li data-secret="linkedin">
              <div className={ROW}>
                <div>
                  <p className={NAME}>LinkedIn <span className="font-normal text-stone-500">(deep outreach only)</span></p>
                  {statusLine('linkedin', describeRow(linkedin))}
                </div>
                <div className="flex gap-2">
                  <Button variant="secondary" onClick={() => { setMessage(null); setError(null); setRiskAccepted(false); setRiskTyped(''); setEditingLinkedIn('') }} disabled={busy}>
                    {linkedin.set ? 'Replace' : 'Set cookie'}
                  </Button>
                  {linkedin.source === 'store' && (
                    <Button variant="ghost" onClick={handleRemoveLinkedIn} disabled={busy}>Remove</Button>
                  )}
                </div>
              </div>
              {help === 'linkedin:row' && <div className="pb-3"><HelpPanel id="linkedin" /></div>}
              {editingLinkedIn !== null && (
                <form className={FORM} autoComplete="off" onSubmit={(e) => { e.preventDefault(); handleSaveLinkedIn() }}>
                  <p className={NAME}>Set LinkedIn cookie</p>
                  <p className="text-xs text-stone-700 dark:text-stone-300">
                    Deep mode automates linkedin.com with your session cookie. This may violate LinkedIn&apos;s User Agreement and can
                    result in <strong>permanent account suspension</strong>. Default search mode does not log in.
                  </p>
                  <label className="flex items-start gap-2 text-xs text-stone-700 dark:text-stone-300">
                    <input type="checkbox" checked={riskAccepted} onChange={(e) => setRiskAccepted(e.target.checked)} className="mt-0.5" />
                    <span>I understand this may violate LinkedIn&apos;s Terms of Service and could ban my account.</span>
                  </label>
                  <Input
                    label='Type "I understand" to confirm'
                    value={riskTyped}
                    onChange={(e) => setRiskTyped(e.target.value)}
                    autoComplete="off"
                  />
                  <Input
                    label="li_at cookie"
                    placeholder="Paste your cookie"
                    type="password"
                    value={editingLinkedIn}
                    disabled={!linkedInRiskConfirmed({ accepted: riskAccepted, typed: riskTyped })}
                    onChange={(e) => setEditingLinkedIn(e.target.value)}
                    autoComplete="off"
                    spellCheck={false}
                  />
                  {formHelp('linkedin')}
                  <div className="flex gap-2">
                    <Button type="submit" disabled={busy || !editingLinkedIn || !linkedInRiskConfirmed({ accepted: riskAccepted, typed: riskTyped })}>Save cookie</Button>
                    <Button type="button" variant="ghost" onClick={() => setEditingLinkedIn(null)} disabled={busy}>Cancel</Button>
                  </div>
                </form>
              )}
            </li>
          </ul>
        )}

        <p className="text-xs text-stone-500">
          The active provider is chosen in AI Provider ({selectedProvider || 'none selected'}). A key from <code>.env</code> is used only
          when no key is stored here.
        </p>
      </div>
    </Card>
  )
}
