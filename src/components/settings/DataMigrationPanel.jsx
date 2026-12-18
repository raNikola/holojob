import Card from '../ui/Card'
import ApplicationMigrationPanel from './ApplicationMigrationPanel'
import JobStatePanel from './JobStatePanel'
import OwnerDataPanel from './OwnerDataPanel'
import CandidatePanel from './CandidatePanel'
import AiMemoryPanel from './AiMemoryPanel'

/**
 * Settings > Data & backups > Data migration: the copies from this browser to the server: the old per-job tracking into the application store,
 * Saved / Rejected / Keep into the job state, the owner's per-ad data, the profile with the intelligence, and AI Memory.
 * The server cannot see the browser's list, so only the dry runs below can say what is left; "To migrate 0" in both means nothing is.
 */
export default function DataMigrationPanel() {
  return (
    <Card title="Data migration" description="Copies what this browser still holds to the server. Each dry run writes nothing and shows what would move; when both show 0 to migrate, there is nothing left.">
      <div className="space-y-4">
        <ApplicationMigrationPanel />
        <JobStatePanel />
        <OwnerDataPanel />
        <CandidatePanel />
        <AiMemoryPanel />
      </div>
    </Card>
  )
}
