import { useEffect, useState } from 'react'
import Tabs from '../ui/Tabs'
import SourcePerformanceScreen from './SourcePerformanceScreen'
import CompaniesScreen from '../companies/CompaniesScreen'
import { OPEN_SOURCES_TAB_EVENT, loadSourcesTab, persistSourcesTab } from '../../modules/appNavigation'

const SOURCES_TABS = [
  { id: 'performance', label: 'Performance' },
  { id: 'companies', label: 'Companies' },
]

/**
 * Sources (owner brief 2026-12-10): where the ads come from. Performance: what each source gave you, with the switch that decides whether Run full pipeline searches it
 * (it was Settings > Sources > Job boards). Companies: the watched companies, the way to add more, and the muted ones (it was the Companies screen). Performance is the
 * default tab (own decision: it is the one that changes what the next run does); the tab last open is kept for the session, and `openSourcesTab` asks for one.
 */
export default function SourcesScreen() {
  const [tab, setTab] = useState(loadSourcesTab)

  useEffect(() => {
    const open = (event) => { if (event.detail?.tab) setTab(event.detail.tab) }
    window.addEventListener(OPEN_SOURCES_TAB_EVENT, open)
    return () => window.removeEventListener(OPEN_SOURCES_TAB_EVENT, open)
  }, [])

  const choose = (next) => {
    setTab(next)
    persistSourcesTab(next)
  }

  return (
    <div className="space-y-4">
      <Tabs tabs={SOURCES_TABS} active={tab} onChange={choose} compact />
      {tab === 'performance' && <SourcePerformanceScreen />}
      {tab === 'companies' && <CompaniesScreen />}
    </div>
  )
}
