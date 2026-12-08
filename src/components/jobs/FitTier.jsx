import Badge from '../ui/Badge'
import { adNotReadLabel, fitChipLabel, isBlockedRow, isStaleFitScore, manyUnknownMustsLabel } from '../../modules/jobs/fitTier'
import { INSUFFICIENT_LABEL, NOT_READ_LABEL, isInsufficientData } from '../../modules/jobs/matchScore'
import { matchChipLabel } from '../../modules/jobs/qualification'

/**
 * The fit cell of the Jobs list and the resume list (owner decision 2026-12-01): the job-ops fit score as a chip, "Fit 82", with "Stale" when the
 * answer is from an older profile, CV, prompt or model. A blocked ad shows "Blocked". Without a score: "Not read" / "Insufficient data" when the ad
 * text is missing, else "Not scored". The markers "N of M musts unknown" and "Ad not read" stay beside a score (display only).
 */
export default function FitTier({ job }) {
  if (isBlockedRow(job)) return <Badge variant="warn">Blocked</Badge>
  const chip = fitChipLabel(job)
  if (chip === null) {
    if (isInsufficientData(job)) {
      const label = job?.matchLabel === INSUFFICIENT_LABEL ? INSUFFICIENT_LABEL : NOT_READ_LABEL
      return <span title={(job.insufficientReasons || []).join('. ') || undefined}><Badge variant="medium">{label}</Badge></span>
    }
    return <span className="text-stone-400">Not scored</span>
  }
  const stale = isStaleFitScore(job)
  const unknownMusts = manyUnknownMustsLabel(job)
  return (
    <span className="inline-flex flex-wrap items-center gap-1" title="The job-ops fit score, 0 to 100; the list is ranked by it">
      <Badge variant="high">{chip}</Badge>
      {matchChipLabel(job) && <span title="How much of the ad's mandatory requirements your profile meets"><Badge variant="default">{matchChipLabel(job)}</Badge></span>}
      {stale && <span title="Your profile, CV text, the prompt or the model changed since this answer; it is asked again only when you run the job-ops step."><Badge variant="default">Stale</Badge></span>}
      {unknownMusts && <Badge variant="default">{unknownMusts}</Badge>}
      {adNotReadLabel(job) && <Badge variant="default">{adNotReadLabel(job)}</Badge>}
    </span>
  )
}
