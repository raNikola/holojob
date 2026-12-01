import Badge from '../ui/Badge'
import { eligibilityBadges, rowBadgesOf } from '../../modules/jobs/workAuthorization'

/** The eligibility state, the read status and the location flag ("Unconfirmed", "Insufficient evidence", "Outside your places", ...), as text badges under the location. */
/** On a list row only the badges that change a decision; `detail` (Job Details) shows every one, each with its reason. */
export default function AuthorizationBadge({ job, detail = false }) {
  const all = eligibilityBadges(job)
  const badges = detail ? all : rowBadgesOf(all)
  if (!badges.length) return null
  return (
    <div className="mt-1 flex flex-wrap gap-1">
      {badges.map((badge) => <span key={badge.label} title={badge.reason}><Badge variant={badge.variant}>{badge.label}</Badge></span>)}
    </div>
  )
}
