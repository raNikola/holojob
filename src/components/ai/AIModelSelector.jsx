import { useEffect, useState } from 'react'
import SelectField from '../ui/SelectField'
import { fetchAiModels } from '../../modules/ai/aiClient'
import { ensureApiAvailable } from '../../utils/apiAvailability'

export default function AIModelSelector({ settings, onChange }) {
  const { provider, baseUrl } = settings
  const [models, setModels] = useState([])

  useEffect(() => {
    let cancelled = false
    ensureApiAvailable().then((ok) => {
      if (!ok || cancelled) return
      fetchAiModels({ provider, baseUrl }).then((list) => {
        if (!cancelled && list?.length) setModels(list)
      })
    })
    return () => { cancelled = true }
  }, [provider, baseUrl])

  return (
    <SelectField
      label="Model"
      value={settings.model}
      onChange={(model) => onChange({ ...settings, model })}
      // The model the server holds is always an option, whatever the provider's list says (it may not list it): else the select shows "Select..." for a model that runs.
      options={[...new Set([settings.model, ...models].filter(Boolean))]}
    />
  )
}
