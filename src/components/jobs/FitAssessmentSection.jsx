import Badge from '../ui/Badge'
import { fitScoreOf, isStaleFitScore, rankBasis } from '../../modules/jobs/listRanking'

// The fit of one ad. First the job-ops fit score (owner decision 2026-12-01: it orders the Jobs list): the score and the model's reason, stamped by
// python/job_scoring/jobops_fit.py from the stored answer. Then the P3 fit assessment (owner decision 2026-11-30): the category badge, why, the rule
// that decided it and the ad's own words behind it, stamped by python/job_scoring/fit_assess.py; it no longer orders the list. Nothing here is
// computed or sent.
const VARIANT = { Excellent: 'high', Strong: 'high', Possible: 'medium', Weak: 'low', Irrelevant: 'warn' }

export const REASON_TEXT = {
  weak_overlap: 'Weak overlap: the profile shows little of what the ad asks for, or the work or level is further from your target.',
  insufficient_information: 'Insufficient information: the ad or the profile does not say enough to judge.',
}

const RULE_TEXT = {
  E: 'Every Excellent condition holds: target-role work, nearly all core requirements shown, transferable experience, a fitting level.',
  S: 'Every Strong condition holds: target-role work, most core requirements shown or transferable, a level within one step.',
}

const SECOND_OPINION_TEXT = {
  agrees: 'The role classifier agreed (an older answer): a different career track.',
  pending: 'The assessment reads a different career track; there is no second opinion (the role classifier is retired), so the ad stays Possible.',
  disagrees: 'The assessment reads a different career track, but the role classifier (retired) did not agree, so the ad stays Possible.',
}

// Where the ad sits in the Jobs list's default order and why (listRanking.js, owner decision 2026-12-01); shown with or without a score.
// `note` is the ranking layer's sentence naming every non-zero adjustment (owner brief 2026-12-01); empty while the layer takes nothing off this ad.
function RankBasis({ job, note }) {
  return <p className="text-xs text-stone-500">List position: {rankBasis(job, note).text}</p>
}

// The job-ops fit score and the model's reason (owner decision 2026-12-01).
export function JobopsFitScore({ job, note = '' }) {
  const score = fitScoreOf(job)
  return (
    <div className="space-y-2 rounded-lg border border-stone-200 p-3 dark:border-stone-800">
      <h4 className="text-xs font-semibold uppercase tracking-wide text-stone-500">Fit score</h4>
      {score === null
        ? <p className="text-sm text-stone-700 dark:text-stone-300">Not scored yet: no job-ops fit score for this ad.</p>
        : (
          <>
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span className="text-lg font-semibold text-stone-900 dark:text-stone-100">{score}</span>
              <span className="text-stone-500">of 100 (job-ops fit score)</span>
              {isStaleFitScore(job) && <span title="Your profile, CV text, the prompt or the model changed since this answer; the next job-ops run asks again."><Badge variant="default">Stale</Badge></span>}
            </div>
            {job.jobopsReason && <p className="text-sm text-stone-700 dark:text-stone-300">{job.jobopsReason}</p>}
          </>
        )}
      <RankBasis job={job} note={note} />
    </div>
  )
}

export default function FitAssessmentSection({ job, rankingNote = '' }) {
  if (!job) return null
  if (!job.fitCategory) return <JobopsFitScore job={job} note={rankingNote} />
  const quotes = Array.isArray(job.fitQuotes) ? job.fitQuotes.filter((q) => typeof q === 'string' && q.trim()) : []
  const rule = job.fitRule ? RULE_TEXT[job.fitRule] ?? job.fitRule : null
  return (
    <>
    <JobopsFitScore job={job} note={rankingNote} />
    <details className="space-y-2 rounded-lg border border-stone-200 p-3 dark:border-stone-800">
      <summary className="cursor-pointer text-xs font-semibold uppercase tracking-wide text-stone-500">Old P3 assessment (retired): {job.fitCategory}</summary>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <Badge variant={VARIANT[job.fitCategory] || 'default'}>{job.fitCategory}</Badge>
        {job.fitCurrent === false && <span title="Your profile or the assessment prompt changed since this answer; the next Re-scrape asks again."><Badge variant="default">Stale</Badge></span>}
      </div>
      {job.fitReason && <p className="text-sm text-stone-700 dark:text-stone-300">{REASON_TEXT[job.fitReason] ?? job.fitReason}</p>}
      {rule && <p className="text-sm text-stone-700 dark:text-stone-300">Rule: {rule}</p>}
      {job.fitSecondOpinion && <p className="text-sm text-stone-700 dark:text-stone-300">{SECOND_OPINION_TEXT[job.fitSecondOpinion] ?? job.fitSecondOpinion}</p>}
      {quotes.length > 0 && (
        <div>
          <h5 className="mb-1 text-xs font-semibold uppercase tracking-wide text-stone-500">From the ad</h5>
          <ul className="list-disc space-y-1 pl-5 text-sm text-stone-700 dark:text-stone-300">
            {quotes.map((quote) => <li key={quote}>&ldquo;{quote}&rdquo;</li>)}
          </ul>
        </div>
      )}
    </details>
    </>
  )
}
