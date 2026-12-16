import Card from '../ui/Card'
import ApplicationMigrationPanel from './ApplicationMigrationPanel'
import JobStatePanel from './JobStatePanel'
import OwnerDataPanel from './OwnerDataPanel'
import CandidatePanel from './CandidatePanel'

/**
 * Settings > Data & backups > Data migration: the two copies from this browser to the server that still exist while the job list lives in
 * the browser (Step 5 not built): the old per-job tracking into the application store, and Saved / Rejected / Keep into job-state.json.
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
      </div>
    </Card>
  )
}
