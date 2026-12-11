import { useState } from 'react'
import Tabs from '../ui/Tabs'
import CvLibrary from './CvLibrary'
import ResumeLibrary from '../resumes/ResumeLibrary'
import { loadCvsTab, persistCvsTab } from '../../modules/appNavigation'

const CVS_TABS = [
  { id: 'master', label: 'Master CVs' },
  { id: 'tailored', label: 'Tailored CVs' },
]

/**
 * CVs (owner brief 2026-12-10): one entry in Candidate. Master CVs is the old My CVs (the CVs you uploaded; the default tab), Tailored CVs is the old Resumes (the
 * documents made for one ad). The two keep their own data and functions; this screen only holds the two tabs. The tab last open is kept for the session, and an old
 * view id (my-cvs, resumes) opens the matching tab (`resolveView` stores it before this screen mounts).
 */
export default function CvsScreen({ onNavigate }) {
  const [tab, setTab] = useState(loadCvsTab)

  const choose = (next) => {
    setTab(next)
    persistCvsTab(next)
  }

  return (
    <div className="space-y-4">
      <Tabs tabs={CVS_TABS} active={tab} onChange={choose} compact />
      {tab === 'master' && <CvLibrary />}
      {tab === 'tailored' && <ResumeLibrary onNavigate={onNavigate} />}
    </div>
  )
}
