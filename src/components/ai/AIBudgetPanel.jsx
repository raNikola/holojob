import { useCallback, useEffect, useState } from 'react'
import Card from '../ui/Card'
import Button from '../ui/Button'
import Input from '../ui/Input'
import Alert from '../ui/Alert'
import Badge from '../ui/Badge'
import {
  formFromSettings, loadGateUsage, saveGatePricing, saveGateSettings, settingsFromForm, withSubscriptionFeature,
} from '../../modules/ai/gateClient'
import { fetchAiSelection, putAiSelection } from '../../modules/ai/aiSelectionClient'
import AIServiceTierSelector from './AIServiceTierSelector'
import { Notify } from '../../context/ToastContext'

const CLASS_VARIANT = { free: 'high', local: 'high', subscription: 'high', paid: 'medium', unknown: 'warn' }
const money = (n, cur) => `${Number(n || 0).toFixed(4)} ${cur}`
const priceText = (p) => (p == null ? '—' : String(p))

/** Raises the save's toast, and shows the two-step confirm inline for a save that raises what the gate allows. */
function SaveResult({ result, onConfirm, busy }) {
  if (!result) return null
  if (result.needsConfirm) {
    return (
      <Alert variant="error" title="Confirm: this lets the app spend more or run more by itself">
        <ul className="list-disc pl-5">{result.increases.map((line) => <li key={line}>{line}</li>)}</ul>
        <Button className="mt-3" onClick={onConfirm} disabled={busy}>Confirm and save</Button>
      </Alert>
    )
  }
  if (result.errors) return <Notify kind="failed" title="Failed to save budget">{result.errors.join('; ')}</Notify>
  if (result.ok) {
    return (
      <Notify token={result} kind="activated" title="Saved budget" detail={(result.warnings || []).join(' ') || undefined} />
    )
  }
  return null
}

function UsageBucket({ title, bucket, currency }) {
  return (
    <div className="rounded-lg border border-stone-200 p-3 text-sm dark:border-stone-700">
      <p className="font-medium">{title}</p>
      <p>Spend (estimate): {money(bucket.cost, currency)}</p>
      <p>Calls: {bucket.calls} ({bucket.paidCalls} paid, {bucket.subscriptionCalls || 0} on the Claude subscription)</p>
      <p>Refused: {bucket.refused}</p>
      {bucket.unpricedPaidCalls > 0 && <p className="text-xs text-red-600">{bucket.unpricedPaidCalls} paid calls had no known price.</p>}
    </div>
  )
}

function BreakdownTable({ title, data }) {
  const rows = Object.entries(data || {})
  if (!rows.length) return null
  return (
    <div className="overflow-x-auto">
      <p className="mb-1 text-sm font-medium">{title} (this month)</p>
      <table className="w-full text-left text-xs">
        <thead><tr><th>Name</th><th>Calls</th><th>Refused</th><th>Cost</th></tr></thead>
        <tbody>
          {rows.map(([name, b]) => (
            <tr key={name}><td>{name}</td><td>{b.calls}</td><td>{b.refused}</td><td>{Number(b.cost).toFixed(4)}</td></tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function PricingTable({ usage, reload }) {
  const [editing, setEditing] = useState(null)
  const [draft, setDraft] = useState({})
  const [result, setResult] = useState(null)
  const [busy, setBusy] = useState(false)
  const [showAll, setShowAll] = useState(false)
  const entries = usage.pricing?.entries || []
  // In use: a model with a price (a wildcard row with none is a provider default, not a model in use) or one the owner edited.
  const inUse = (e) => e.origin === 'override' || e.inputPerMTok != null || e.outputPerMTok != null
  const shown = showAll ? entries : entries.filter(inUse)
  const overrides = entries.filter((e) => e.origin === 'override')
  const stripped = (e) => ({
    provider: e.provider, model: e.model, class: e.class, inputPerMTok: e.inputPerMTok ?? null,
    outputPerMTok: e.outputPerMTok ?? null, source: e.source ?? null,
  })

  const send = async (list, confirm) => {
    setBusy(true)
    const r = await saveGatePricing(list, confirm).catch((e) => ({ errors: [e.message] }))
    setBusy(false)
    setResult(r)
    if (r.ok) { setEditing(null); reload() }
    return r
  }

  const candidate = () => {
    const price = (v) => (String(v ?? '').trim() === '' ? null : Number(v))
    const row = {
      provider: draft.provider, model: draft.model, class: draft.class,
      inputPerMTok: price(draft.inputPerMTok), outputPerMTok: price(draft.outputPerMTok), source: draft.source || null,
    }
    return [...overrides.filter((o) => !(o.provider === row.provider && o.model === row.model)).map(stripped), row]
  }

  return (
    <div className="space-y-3">
      <p className="text-xs text-stone-500">
        Unknown is treated as paid. Free or priced needs a source note (the provider&apos;s price page). Prices are per
        1M tokens in {usage.pricing?.currency}. Edits are kept in {usage.pricingOverridesFile}.
      </p>
      <div className="overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead><tr><th>Provider / model</th><th>Class</th><th>In</th><th>Out</th><th>Source</th><th /></tr></thead>
          <tbody>
            {shown.map((e) => {
              const key = `${e.provider}/${e.model}`
              const open = editing === key
              return (
                <tr key={key} className="align-top">
                  <td>{key}{e.origin === 'override' && <span className="ml-1 text-teal-700"> (edited)</span>}</td>
                  <td>
                    {open ? (
                      <select value={draft.class} onChange={(ev) => setDraft({ ...draft, class: ev.target.value })}>
                        {['free', 'local', 'paid', 'unknown'].map((c) => <option key={c}>{c}</option>)}
                      </select>
                    ) : <Badge variant={CLASS_VARIANT[e.class]}>{e.class}</Badge>}
                  </td>
                  <td>{open ? <input className="w-16" aria-label="input price" value={draft.inputPerMTok} onChange={(ev) => setDraft({ ...draft, inputPerMTok: ev.target.value })} /> : priceText(e.inputPerMTok)}</td>
                  <td>{open ? <input className="w-16" aria-label="output price" value={draft.outputPerMTok} onChange={(ev) => setDraft({ ...draft, outputPerMTok: ev.target.value })} /> : priceText(e.outputPerMTok)}</td>
                  <td>{open ? <input className="w-48" aria-label="source note" value={draft.source} placeholder="where this comes from" onChange={(ev) => setDraft({ ...draft, source: ev.target.value })} /> : (e.source || '—')}</td>
                  <td className="whitespace-nowrap">
                    {open ? (
                      <>
                        <Button variant="secondary" className="!text-xs" disabled={busy} onClick={() => send(candidate(), false)}>Save</Button>
                        <Button variant="ghost" className="!text-xs" onClick={() => { setEditing(null); setResult(null) }}>Cancel</Button>
                      </>
                    ) : (
                      <>
                        <Button variant="ghost" className="!text-xs" onClick={() => { setEditing(key); setResult(null); setDraft({ provider: e.provider, model: e.model, class: e.class, inputPerMTok: e.inputPerMTok ?? '', outputPerMTok: e.outputPerMTok ?? '', source: e.source ?? '' }) }}>Edit</Button>
                        {e.origin === 'override' && (
                          <Button variant="ghost" className="!text-xs" disabled={busy} onClick={() => send(overrides.filter((o) => o !== e).map(stripped), false)}>Reset</Button>
                        )}
                      </>
                    )}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      {entries.length > shown.length && <Button variant="ghost" className="!text-xs" onClick={() => setShowAll(true)}>Show all ({entries.length})</Button>}
      {showAll && <Button variant="ghost" className="!text-xs" onClick={() => setShowAll(false)}>Show only models in use</Button>}
      <SaveResult result={result} busy={busy} onConfirm={() => send(editing ? candidate() : [], true)} />
    </div>
  )
}

// The usage table shows the feature ids of the ledger; this is how an id is worded for the reader (the ids themselves do not change).
const FEATURE_LABELS = { tailoring: 'documents', 'job-import': 'job import', 'project-scan': 'project scan' }
const featureLabel = (id) => FEATURE_LABELS[id] || id

function ModuleTable({ today, month }) {
  const names = [...new Set([...Object.keys(month || {}), ...Object.keys(today || {})])]
  if (!names.length) return null
  const cell = (b) => (b ? `${Number(b.cost).toFixed(4)} (${b.calls} calls)` : '—')
  return (
    <div className="overflow-x-auto">
      <p className="mb-1 text-sm font-medium">Spend by module</p>
      <table className="w-full text-left text-xs">
        <thead><tr><th>Module</th><th>Today</th><th>This month</th><th>Refused (month)</th></tr></thead>
        <tbody>
          {names.map((name) => (
            <tr key={name}><td>{featureLabel(name)}</td><td>{cell(today?.[name])}</td><td>{cell(month?.[name])}</td><td>{month?.[name]?.refused ?? 0}</td></tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

const TIER_SELECT = 'rounded border border-stone-300 px-2 py-1 text-sm dark:border-stone-600 dark:bg-stone-800'

/** One select for a step's own service tier; `inherit` is the "As the default tier" choice (the step then takes the default of the AI Provider). */
function TierSelect({ label, value, onChange, inherit = true }) {
  return (
    <select aria-label={label} className={TIER_SELECT} value={value} onChange={(e) => onChange(e.target.value)}>
      {inherit && <option value="">As the default tier</option>}
      <option value="flex">Flex (half price, may be unavailable)</option>
      <option value="standard">Standard</option>
    </select>
  )
}

/**
 * The default service tier (the selection's `serviceTier`, owner's "Processing option" before): the tier of every OpenAI call that has no tier of its own
 * in the table (the browser AI features, and any step set to "As the default tier"). It lives in the AI Provider selection file, so it saves on its own
 * through a partial selection save and never touches the budget form. Shown only for OpenAI, the only provider with more than one price per model.
 */
function DefaultTierRow() {
  const [selection, setSelection] = useState(null)
  const [tier, setTier] = useState('standard')
  const [message, setMessage] = useState(null)
  useEffect(() => {
    let alive = true
    fetchAiSelection().then((loaded) => {
      if (!alive || !loaded.ok) return
      setSelection(loaded.data.selection)
      setTier(loaded.data.selection?.serviceTier === 'flex' ? 'flex' : 'standard')
    })
    return () => { alive = false }
  }, [])
  if (selection?.provider !== 'openai') return null
  const save = async () => {
    const saved = await putAiSelection({ serviceTier: tier })
    setMessage(saved.ok ? 'Saved.' : (saved.errors || [saved.error || 'Not saved']).join('; '))
  }
  return (
    <tr className="align-top">
      <td className="py-2 pr-3 font-medium">Default tier</td>
      <td className="py-2 pr-3 text-xs text-stone-500">&mdash;</td>
      <td className="py-2 pr-3">
        <AIServiceTierSelector value={tier} onChange={setTier} />
        <button type="button" onClick={save} className="mt-1 rounded border border-stone-300 px-2 py-0.5 text-xs dark:border-stone-600">Save default tier</button>
        {message && <span role="status" className="ml-2 text-xs text-stone-500">{message}</span>}
      </td>
      <td className="py-2 text-xs text-stone-600 dark:text-stone-400">Every OpenAI call without a tier of its own in this table (the browser AI features included).</td>
    </tr>
  )
}

/** Models and prices, collapsed; its own load, so it can sit below the AI Provider block. */
export function ModelsAndPricesCard() {
  const [usage, setUsage] = useState(null)
  const reload = useCallback(() => loadGateUsage().then(setUsage, () => setUsage(null)), [])
  useEffect(() => { reload() }, [reload])
  if (!usage) return null
  return (
    <Card title="Models and prices">
      <details>
        <summary className="cursor-pointer text-sm text-teal-700 dark:text-teal-300">Show the price table</summary>
        <div className="mt-3"><PricingTable usage={usage} reload={reload} /></div>
      </details>
    </Card>
  )
}

export default function AIBudgetPanel() {
  const [usage, setUsage] = useState(null)
  const [loadError, setLoadError] = useState(null)
  const [form, setForm] = useState(null)
  const [result, setResult] = useState(null)
  const [busy, setBusy] = useState(false)

  const reload = useCallback(async () => {
    try {
      const u = await loadGateUsage()
      setUsage(u)
      setForm((current) => current || formFromSettings(u.settings))
      setLoadError(null)
    } catch (e) {
      setLoadError(e.message)
    }
  }, [])

  useEffect(() => { reload() }, [reload])

  if (loadError) return <Alert variant="error" title="AI budget">{loadError}. The budget gate needs the app server (npm run serve).</Alert>
  if (!usage || !form) return <p className="text-sm text-stone-500">Loading AI budget…</p>

  const set = (key) => (e) => setForm({ ...form, [key]: e.target.value })
  const cur = usage.settings.currency

  const save = async (confirm) => {
    setBusy(true)
    const r = await saveGateSettings(settingsFromForm(form), confirm).catch((e) => ({ errors: [e.message] }))
    setBusy(false)
    setResult(r)
    if (r.ok) { setForm(formFromSettings(r.settings)); reload() }
  }
  const saveBar = (
    <>
      <Button onClick={() => { setResult(null); save(false) }} disabled={busy}>Save AI budget</Button>
      <SaveResult result={result} busy={busy} onConfirm={() => save(true)} />
    </>
  )
  const tierOf = (field) => (value) => setForm({ ...form, [field]: value })

  return (
    <div className="space-y-6">
      <Card title="Spend and limits" description="Budget 0 = no paid calls; free and local models still run and are logged.">
        <div className="space-y-4">
          {usage.settings.error && <Alert variant="error" title="Settings file unusable">{usage.settings.error}. Paid calls are refused until you save.</Alert>}
          {!usage.settingsFileExists && <p className="text-xs text-stone-500">No settings file yet: budget 0, automatic AI tasks off.</p>}
          <div className="grid gap-3 sm:grid-cols-2">
            <UsageBucket title={`Today (${usage.day})`} bucket={usage.today} currency={cur} />
            <UsageBucket title={`This month (${usage.month})`} bucket={usage.thisMonth} currency={cur} />
          </div>
          <ModuleTable today={usage.todayByFeature} month={usage.byFeature} />
          <div className="grid gap-3 sm:grid-cols-2">
            <Input label="Daily limit" type="number" min="0" step="any" value={form.dailyLimit} onChange={set('dailyLimit')} />
            <Input label="Monthly limit" type="number" min="0" step="any" value={form.monthlyLimit} onChange={set('monthlyLimit')} />
            <Input label="Max paid calls per day (empty = none)" type="number" min="0" step="1" value={form.maxCallsDaily} onChange={set('maxCallsDaily')} />
            <Input label="Max paid calls per month (empty = none)" type="number" min="0" step="1" value={form.maxCallsMonthly} onChange={set('maxCallsMonthly')} />
            <Input label="Re-scrape: spend limit per run (empty = not set, no paid step runs)" type="number" min="0" step="any" value={form.runLimitUsd} onChange={set('runLimitUsd')} />
            <Input label="Re-scrape: ads per run (empty = not set, no paid step runs)" type="number" min="0" step="1" value={form.runLimitAds} onChange={set('runLimitAds')} />
            <Input label="Target number of matched ads (Re-scrape reads down the list until it has this many)" type="number" min="0" step="1" value={form.matchTarget} onChange={set('matchTarget')} />
            <Input label="Estimated output tokens per call" type="number" min="0" step="1" value={form.estimatedOutputTokens} onChange={set('estimatedOutputTokens')} />
            <Input label="Currency" value={form.currency} onChange={set('currency')} />
            <Input label="Timezone (day and month boundaries, IANA)" value={form.timezone} onChange={set('timezone')} placeholder="Europe/Belgrade" />
          </div>
          <details>
            <summary className="cursor-pointer text-sm text-teal-700 dark:text-teal-300">Jobs list size</summary>
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              <Input label="Ads loaded per page (1 to 1000)" type="number" min="1" max="1000" step="1" value={form.jobsPageSize} onChange={set('jobsPageSize')} />
              <Input label="Active list keeps an ad the latest search did not return for (days, 1 to 365)" type="number" min="1" max="365" step="1" value={form.activeWindowDays} onChange={set('activeWindowDays')} />
            </div>
          </details>
          <details>
            <summary className="cursor-pointer text-sm text-teal-700 dark:text-teal-300">By provider / model and the last {usage.recent.length} calls</summary>
            <div className="mt-3 space-y-4">
              <BreakdownTable title="By provider / model" data={usage.byProvider} />
              <div className="overflow-x-auto">
                <p className="mb-1 text-sm font-medium">Last {usage.recent.length} calls (from the append-only ledger; costs are estimates; rows cannot be edited or deleted here)</p>
                <table className="w-full text-left text-xs">
                  <thead><tr><th>Time</th><th>Module</th><th>Provider / model</th><th>Class</th><th>Decision</th><th>Cost</th></tr></thead>
                  <tbody>
                    {usage.recent.map((r) => (
                      <tr key={r.id} title={r.reason || r.error || ''}>
                        <td>{r.ts?.slice(0, 19).replace('T', ' ')}</td><td>{featureLabel(r.feature)}</td>
                        <td>{r.provider}/{r.model || '-'}</td><td>{r.class}</td>
                        <td>{r.decision}{r.decision === 'refused' && r.reason ? `: ${r.reason}` : ''}</td>
                        <td>{r.cost == null ? '—' : Number(r.cost).toFixed(4)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </details>
          <p className="text-xs text-stone-500">
            Limits are in {cur}. A paid call also needs a known price in Models and prices. Raising a limit, removing a call cap or turning a paid step or automation
            on asks you to confirm before it is saved; lowering never does. The minimum fit score and the other list options are on the Jobs page.
          </p>
          {saveBar}
        </div>
      </Card>

      <Card title="Paid steps and service tiers" description="One row per step: its switch, its service tier, and what it sends to the AI provider. A step's own tier wins over the default tier.">
        <div className="space-y-4">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead><tr className="text-xs uppercase tracking-wide text-stone-500"><th className="pb-2 pr-3">Step</th><th className="pb-2 pr-3">Switch</th><th className="pb-2 pr-3">Service tier</th><th className="pb-2">What it sends</th></tr></thead>
              <tbody className="divide-y divide-stone-100 dark:divide-stone-800">
                <DefaultTierRow />
                <tr className="align-top">
                  <td className="py-2 pr-3 font-medium">Reading</td>
                  <td className="py-2 pr-3 text-xs text-stone-500">No switch: runs in Re-scrape while a run limit is set</td>
                  <td className="py-2 pr-3"><TierSelect label="Reading service tier" value={form.readingServiceTier} onChange={tierOf('readingServiceTier')} /></td>
                  <td className="py-2 text-xs text-stone-600 dark:text-stone-400">The ad text only. No candidate data.</td>
                </tr>
                <tr className="align-top">
                  <td className="py-2 pr-3 font-medium">Matching</td>
                  <td className="py-2 pr-3">
                    <label className="flex items-start gap-2 text-sm">
                      <input type="checkbox" className="mt-1" checked={form.allowQualification} onChange={(e) => setForm({ ...form, allowQualification: e.target.checked })} />
                      <span>Allowed (on needs a confirm)</span>
                    </label>
                  </td>
                  <td className="py-2 pr-3"><TierSelect label="Matching service tier" value={form.matchingServiceTier} onChange={tierOf('matchingServiceTier')} /></td>
                  <td className="py-2 text-xs text-stone-600 dark:text-stone-400">The ad&apos;s mandatory requirements and a record of your experience, skills, certifications and education (employer names masked). Never your name, e-mail, phone, links, salary or location.</td>
                </tr>
                <tr className="align-top">
                  <td className="py-2 pr-3 font-medium">Job-ops fit score</td>
                  <td className="py-2 pr-3">
                    <label className="flex items-start gap-2 text-sm">
                      <input type="checkbox" className="mt-1" checked={form.allowJobopsFit} onChange={(e) => setForm({ ...form, allowJobopsFit: e.target.checked })} />
                      <span>Allowed (on needs a confirm)</span>
                    </label>
                  </td>
                  <td className="py-2 pr-3 space-y-1">
                    <TierSelect label="Job-ops fit score service tier" value={form.fitServiceTier} inherit={false} onChange={tierOf('fitServiceTier')} />
                    <label className="flex items-start gap-2 text-xs">
                      <input type="checkbox" className="mt-0.5" checked={form.fitStandardReask} onChange={(e) => setForm({ ...form, fitStandardReask: e.target.checked })} />
                      <span>If flex cannot serve a call, ask it once more at Standard (about twice the price, inside the run limit; on needs a confirm)</span>
                    </label>
                  </td>
                  <td className="py-2 text-xs text-stone-600 dark:text-stone-400">The ad and your CV summary, including location, relocation and work mode. Never your name, e-mail, phone or links. Re-scrape runs it for new ads and for Active ads with no answer yet; a stale answer is never re-paid by a run.</td>
                </tr>
                <tr className="align-top">
                  <td className="py-2 pr-3 font-medium">Role classification</td>
                  <td className="py-2 pr-3 text-xs text-stone-500">No switch: runs in Re-scrape while a run limit is set</td>
                  <td className="py-2 pr-3 space-y-1">
                    <TierSelect label="Role classification service tier" value={form.classificationServiceTier} onChange={tierOf('classificationServiceTier')} />
                    <Input label="Asks again for an ad whose class answer anchored no class (retries, 0 to 5)" type="number" min="0" max="5" step="1" value={form.classifyRetries} onChange={set('classifyRetries')} />
                  </td>
                  <td className="py-2 text-xs text-stone-600 dark:text-stone-400">The ad title and text (contacts masked) and the closed lists of roles and competencies. No candidate data.</td>
                </tr>
                <tr className="align-top">
                  <td className="py-2 pr-3 font-medium">Engine fill</td>
                  <td className="py-2 pr-3">
                    <label className="flex items-start gap-2 text-sm">
                      <input type="checkbox" className="mt-1" checked={form.allowEngineFill} onChange={(e) => setForm({ ...form, allowEngineFill: e.target.checked })} />
                      <span>Allowed (on needs a confirm)</span>
                    </label>
                  </td>
                  <td className="py-2 pr-3"><TierSelect label="Engine fill service tier" value={form.engineServiceTier} onChange={tierOf('engineServiceTier')} /></td>
                  <td className="py-2 text-xs text-stone-600 dark:text-stone-400">The ad and a redacted evidence index built from your profile. Never your name, e-mail, phone or links.</td>
                </tr>
              </tbody>
            </table>
          </div>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" checked={form.automationEnabled} onChange={(e) => setForm({ ...form, automationEnabled: e.target.checked })} />
            <span>Automatic AI tasks (scheduled pipeline, enrichment without --manual). Off by default; on needs a confirm.</span>
          </label>
          <details>
            <summary className="cursor-pointer text-sm text-teal-700 dark:text-teal-300">Claude Code on my flat Claude subscription</summary>
            <div className="mt-3 space-y-2">
              <label className="flex items-start gap-2 text-sm">
                <input type="checkbox" className="mt-1" checked={form.subscriptionEnabled} onChange={(e) => setForm({ ...form, subscriptionEnabled: e.target.checked })} />
                <span>
                  Calls for {form.subscriptionFeatures.join(', ')} are not charged against the budget (cost 0, still logged). They use your plan&apos;s usage allowance and
                  send the redacted ad and a profile summary to Anthropic. Off by default; on needs a confirm.
                </span>
              </label>
              <label className="flex items-start gap-2 text-sm">
                <input type="checkbox" className="mt-1" checked={form.subscriptionFeatures.includes('job-import')}
                  onChange={(e) => setForm({ ...form, subscriptionFeatures: withSubscriptionFeature(form.subscriptionFeatures, 'job-import', e.target.checked) })} />
                <span>
                  Also cover reading a job page&apos;s missing fields (Add job &gt; &quot;Extract the missing fields with AI&quot;, feature job-import). It sends the page text, with your
                  name, e-mail addresses, phone numbers and links removed, to Anthropic, only after you confirm in that form. Adding it needs a confirm here.
                </span>
              </label>
              <Input label="Max subscription calls per day" type="number" min="1" step="1" value={form.subscriptionMaxCallsDaily} onChange={set('subscriptionMaxCallsDaily')} />
            </div>
          </details>
          {saveBar}
        </div>
      </Card>
    </div>
  )
}
