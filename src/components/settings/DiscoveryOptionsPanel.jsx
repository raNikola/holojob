import { useCallback, useEffect, useState } from 'react'
import { Loader2 } from 'lucide-react'
import Card from '../ui/Card'
import Button from '../ui/Button'
import { fetchSources, saveSourceNumbers } from '../../modules/sources/sourcesClient'
import { discoveryDraftFrom, discoveryChanges } from '../../modules/sources/discoveryOptions'
import { Notify } from '../../context/ToastContext'
import { openSourcesTab } from '../../modules/appNavigation'

const MODE_HELP = {
  title_only: 'No ad page is read. An ad that passes the title filter is saved without its text, so it has no fit score until the text is read.',
  after_title_filter: 'One ad page is read for each ad that passed the title filter and has no stored text.',
  all: 'An ad page is read for every ad without stored text, title misses included (their text then gets the free-text role check). Slow and uses the per-run cap.',
}

/** The site switches and the fetch mode; no fetching, so it renders the same in tests. */
export function DiscoveryOptionFields({ data, draft, onChange, disabled = false }) {
  return (
    <div className="space-y-5">
      <fieldset>
        <legend className="text-sm font-medium text-stone-800 dark:text-stone-200">LinkedIn search sites</legend>
        <p className="mt-1 text-xs text-stone-500 dark:text-stone-400">
          The sites the LinkedIn search reads. LinkedIn runs on the engine set in discovery.json (JobDrop or JobSpy); Indeed and Glassdoor run through JobSpy
          and only for countries they support. Other JobDrop sites are not connected.
        </p>
        <ul className="mt-2 flex flex-wrap gap-4">
          {(data?.sites || []).map((site) => (
            <li key={site.name}>
              <label className="flex items-center gap-2 text-sm text-stone-700 dark:text-stone-300">
                <input
                  type="checkbox"
                  checked={draft.sites[site.name] === true}
                  disabled={disabled}
                  onChange={(e) => onChange({ ...draft, sites: { ...draft.sites, [site.name]: e.target.checked } })}
                  className="rounded border-stone-300 text-teal-600 focus:ring-teal-500"
                />
                {site.label}
              </label>
            </li>
          ))}
        </ul>
      </fieldset>
      <div>
        <label htmlFor="description-fetch" className="block text-sm font-medium text-stone-800 dark:text-stone-200">Reading the ad text</label>
        <select
          id="description-fetch"
          value={draft.descriptionFetch}
          disabled={disabled}
          onChange={(e) => onChange({ ...draft, descriptionFetch: e.target.value })}
          className="mt-1 rounded-lg border border-stone-300 bg-white px-2 py-1 text-sm dark:border-stone-700 dark:bg-stone-900"
        >
          {(data?.descriptionFetch?.modes || []).map((mode) => <option key={mode.id} value={mode.id}>{mode.label}</option>)}
        </select>
        <p className="mt-1 text-xs text-stone-500 dark:text-stone-400">{MODE_HELP[draft.descriptionFetch]}</p>
      </div>
    </div>
  )
}

export default function DiscoveryOptionsPanel() {
  const [data, setData] = useState(null)
  const [draft, setDraft] = useState({ sites: {}, descriptionFetch: 'after_title_filter' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const [message, setMessage] = useState(null)

  const apply = useCallback((answer) => {
    setData(answer)
    setDraft(discoveryDraftFrom(answer))
    setError(null)
  }, [])

  useEffect(() => {
    let cancelled = false
    fetchSources().then((result) => {
      if (cancelled) return
      if (result.ok) apply(result.data)
      else setError(result.data?.error || 'Pipeline API offline: these settings cannot be read or changed.')
    })
    return () => { cancelled = true }
  }, [apply])

  const payload = data ? discoveryChanges(draft, data) : null

  const handleSave = async () => {
    if (!payload) return
    setBusy(true)
    setMessage(null)
    const result = await saveSourceNumbers(payload)
    setBusy(false)
    if (result.ok) {
      apply(result.data)
      setMessage('Saved. The next Run full pipeline uses these.')
    } else {
      setError(result.data?.errors?.join('; ') || result.data?.error || 'Not saved.')
    }
  }

  return (
    <Card title="Search sites and ad text" description="Which sites the LinkedIn search reads, and whether ad pages are read during Run full pipeline. Tuning numbers stay in data/config/discovery.json.">
      {!data && !error && <p className="text-sm text-stone-500"><Loader2 className="mr-1 inline h-4 w-4 animate-spin" />Loading…</p>}
      {data && <DiscoveryOptionFields data={data} draft={draft} disabled={busy} onChange={setDraft} />}
      <div className="mt-4 flex items-center gap-3">
        <Button onClick={handleSave} disabled={busy || !payload}>
          {busy && <Loader2 className="h-4 w-4 animate-spin" />}
          Save
        </Button>
        <Notify when={message} token={message} kind="activated" title="Saved discovery options">{message}</Notify>
      </div>
      <p className="mt-3 text-xs text-stone-500 dark:text-stone-400">
        Which job boards Run full pipeline searches (and the terms of the opt-in ones) is set on{' '}
        <button type="button" onClick={() => openSourcesTab('performance')} className="text-teal-700 underline dark:text-teal-300">Sources</button>, in the Performance tab.
      </p>
      <Notify when={error} kind="failed" title="Failed to save discovery options">{error}</Notify>
    </Card>
  )
}
