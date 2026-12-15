import { sourceLabel } from '../../modules/sources/sourceLabel.js'
import { useState } from 'react'
import { ExternalLink } from 'lucide-react'
import Badge from '../ui/Badge'
import FitScore from './FitScore'
import KeptRescoreButton from './KeptRescoreButton'
import { adNotReadLabel, manyUnknownMustsLabel } from '../../modules/jobs/fitTier'
import JobTailorActions from './JobTailorActions'
import ApplicationTrackerPanel from './ApplicationTrackerPanel'
import JobAIToolsPanel, { AiToolsSection } from '../ai/JobAIToolsPanel'
import RelatedContactsPanel from '../outreach/RelatedContactsPanel'
import { hasMatchScores, isInsufficientData, isNotRead } from '../../modules/jobs/matchScore'
import { getJobProvider } from '../../modules/jobs/jobFilters'
import { isCapReason, workModeStateOf, WORK_MODE_NOT_STATED, WORK_MODE_UNKNOWN } from '../../modules/jobs/workAuthorization'
import { splitMissingSkills } from '../../modules/jobs/missingSkills'
import { rankingNote } from '../../modules/jobs/rankingLayer'
import { useRankingSettings } from '../../modules/jobs/useRankingSettings'
import AuthorizationBadge from './AuthorizationBadge'
import JobDescription from './JobDescription'
import { formatSeen, historyBadges } from '../../modules/jobs/jobHistory'
import { formatMonthlyEur, salaryBadges } from '../../modules/jobs/jobSalary'
import { contractLine } from '../../modules/jobs/contractWording'
import FitAssessmentSection from './FitAssessmentSection'
import MatchSection from './MatchSection'
import ManualJobSection from './ManualJobSection'
import PasteDescriptionBox from './PasteDescriptionBox'
import EmployerRefreshBox from './EmployerRefreshBox'
import { jobStatusLabel } from '../../modules/jobs/manualJob'
import { applyBySourceWords, relativeAge, sourceDateOf } from '../../modules/jobs/adDate'
import { dayOf, deadlineDayOf } from '../../modules/jobs/jobDeadline'
import EngineShadowSection, { EngineShadowBadge } from './EngineShadowSection'
import { LABELS_NOTE, labelChips, repostBadge, textCheckChip, useAdDerived } from '../../modules/jobs/adDerived'

const WORK_MODE_WORDS = { remote: 'Yes', hybrid: 'Hybrid', onsite: 'Onsite, not remote', [WORK_MODE_NOT_STATED]: 'Not stated', [WORK_MODE_UNKNOWN]: '—' }

const DIMENSION_LABELS = {
  roleMatch: 'Role',
  skillMatch: 'Skill',
  industryMatch: 'Industry',
  experienceMatch: 'Experience',
  locationMatch: 'Location',
  cultureMatch: 'Culture',
}

export function ScoreBreakdown({ breakdown }) {
  if (!breakdown) return null
  return (
    <div className="space-y-2">
      <h4 className="text-xs font-semibold uppercase tracking-wide text-stone-500">Score breakdown</h4>
      {Object.entries(breakdown).map(([key, val]) => (
        <div key={key}>
          <div className="mb-1 flex justify-between text-xs">
            <span>{DIMENSION_LABELS[key] || key}</span>
            <span className="text-stone-500">{val.raw} · w{val.weight}</span>
          </div>
          <div className="h-2 overflow-hidden rounded-full bg-stone-100 dark:bg-stone-800">
            <div className="h-full rounded-full bg-teal-500" style={{ width: `${val.raw}%` }} />
          </div>
        </div>
      ))}
    </div>
  )
}

export function SkillChips({ skills, variant }) {
  if (!skills?.length) return <p className="text-xs text-stone-500">None</p>
  const colors = variant === 'missing'
    ? 'bg-amber-50 text-amber-800 dark:bg-amber-950 dark:text-amber-200'
    : 'bg-emerald-50 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200'
  return (
    <div className="flex flex-wrap gap-1">
      {skills.map((s) => (
        <span key={s} className={`rounded-tag px-2 py-0.5 text-xs ${colors}`}>{s}</span>
      ))}
    </div>
  )
}

/** The job's facts, scores, fit, AI tools and contacts. The drawer turns the last two off; the full-details page keeps them, unless the job has no stored row to write to. */
/** Why a score deserves less trust, or why there is none. Shown beside the score; it never changes it. */
export function ConfidenceNote({ job }) {
  const insufficient = isInsufficientData(job)
  const reasons = insufficient ? job.insufficientReasons : job.confidence?.level === 'low' ? job.confidence.reasons : []
  if (!reasons?.length) return null
  return (
    <div className="rounded-lg border border-amber-300 bg-amber-50/60 p-2 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950/20 dark:text-amber-200">
      <p className="font-medium">{insufficient ? (isNotRead(job) ? 'Not read: no Fit Score. Paste the ad text and score again.' : 'Insufficient data: no Fit Score. Paste more of the ad and score again.') : 'Low confidence in this score'}</p>
      <ul className="ml-4 list-disc">{reasons.map((r) => <li key={r}>{r}</li>)}</ul>
    </div>
  )
}

export default function JobDetailBody({ job, apiAvailable, onJobUpdated, onStatusChange, includeTracker = true, includeAiTools = true, includeContacts = true, includeTailor = true, includeLedgerTools = true, onServerAdChanged }) {
  const showScores = hasMatchScores([job])
  const derived = useAdDerived(job.jobId, `${job.description?.length ?? 0}:${job.updatedAt ?? ''}`)
  const chips = labelChips(derived?.labels)
  const textCheck = textCheckChip(derived?.textCheck)
  const repost = repostBadge({ repostCount: derived?.repostCount ?? job.repostCount })
  // A state the owner should see beside the score, not a reason it scored well: a cap, or a check that did not run / could not confirm.
  const isLimit = (r) => isCapReason(r) || r.startsWith('Ceiling not evaluated:') || r.startsWith('Clearance unconfirmed:')
  const limits = (job.reasons || []).filter(isLimit)
  const positiveReasons = (job.reasons || []).filter((r) => !r.startsWith('Red flag:') && !isLimit(r) && !r.startsWith('LLM fit:'))
  const provider = getJobProvider(job)
  const workMode = workModeStateOf(job)
  const { unmatchedRequirements, unnamedSkills, unsplit } = splitMissingSkills(job)
  // The ranking layer's adjustments (Settings), named in the List position line; the displayed score stays the raw job-ops score.
  const ranking = useRankingSettings()
  const [openedAt] = useState(() => Date.now()) // the ad's age is read at the moment the page opened
  const dateToday = dayOf(openedAt)
  const sourceDate = sourceDateOf(job, dateToday)
  const applyBy = deadlineDayOf(job)
  const adjustmentNote = rankingNote(job, ranking, openedAt, derived?.repostCount ?? job.repostCount)
  const showAiTabs = (showScores || job.keptByUser === true) && includeAiTools
  const documents = showScores && includeTailor
    ? <JobTailorActions job={job} apiAvailable={apiAvailable} onJobUpdated={onJobUpdated} />
    : null

  return (
    <div className="space-y-5">
      <dl className="grid grid-cols-2 gap-2 text-sm">
        <div>
          <dt className="text-xs text-stone-500">Location</dt>
          <dd>{job.location || '—'}</dd>
          <AuthorizationBadge job={job} detail />
        </div>
        <div><dt className="text-xs text-stone-500">Provider</dt><dd>{sourceLabel(provider) || '—'}</dd></div>
        <div>
          <dt className="text-xs text-stone-500">Remote</dt>
          <dd title={workMode === WORK_MODE_NOT_STATED ? 'Neither the board nor the ad says whether the job is remote, hybrid or onsite.' : workMode === WORK_MODE_UNKNOWN ? "The ad's read is not loaded in this view: open the full details." : undefined}>{WORK_MODE_WORDS[workMode] ?? workMode}</dd>
        </div>
        {contractLine(job) && (
          <div className="col-span-2">
            <dt className="text-xs text-stone-500">Contract wording</dt>
            <dd title="Read from the ad's own words. It shows what the text mentions, never that the ad accepts one form only; it changes no score and blocks nothing.">{contractLine(job)}</dd>
          </div>
        )}
        {(jobStatusLabel(job.status) || job.keptByUser === true) && (
          <div>
            <dt className="text-xs text-stone-500">Status</dt>
            <dd className="flex flex-wrap gap-1">
              {jobStatusLabel(job.status) && <Badge variant={job.status === 'applied_manually' ? 'applied' : 'default'}>{jobStatusLabel(job.status)}</Badge>}
              {job.keptByUser === true && <Badge variant="high">Keep</Badge>}
            </dd>
          </div>
        )}
        {job.salaryMonthlyEur && (
          <div>
            <dt className="text-xs text-stone-500">Pay (as listed)</dt>
            <dd className="flex flex-wrap items-center gap-1">
              {formatMonthlyEur(job.salaryMonthlyEur)}
              {salaryBadges(job).map((b) => <Badge key={b.label} variant={b.variant}>{b.label}</Badge>)}
            </dd>
          </div>
        )}
        <div>
          <dt className="text-xs text-stone-500">{sourceDate?.kind === 'updated' ? 'Updated' : 'Posted'}</dt>
          <dd title={sourceDate?.title ?? 'The source gives no usable posting date. Found by Holojob is not a substitute.'}>{sourceDate ? `${sourceDate.day} (${relativeAge(sourceDate.time, dateToday)})` : '—'}</dd>
        </div>
        <div><dt className="text-xs text-stone-500">Found by Holojob</dt><dd title="The day Holojob first saw this ad.">{job.firstSeen ? formatSeen(job.firstSeen) : '—'}</dd></div>
        <div><dt className="text-xs text-stone-500">Last seen</dt><dd title="The latest run that saw this ad.">{job.lastSeen ? formatSeen(job.lastSeen) : '—'}</dd></div>
        <div>
          <dt className="text-xs text-stone-500">Apply by</dt>
          <dd title={applyBy ? `Where the date comes from: ${applyBySourceWords(job)}.` : 'Neither the board nor the ad text gives a closing date.'}>
            {applyBy ? `${applyBy} (${applyBySourceWords(job)})` : '—'}
          </dd>
        </div>
        {historyBadges(job).length > 0 && (
          <div>
            <dt className="text-xs text-stone-500">Listing</dt>
            <dd className="flex flex-wrap items-center gap-1">{historyBadges(job).map((b) => <span key={b.label} title={b.reason}><Badge variant={b.variant}>{b.label}</Badge></span>)}</dd>
          </div>
        )}
        {repost && (
          <div>
            <dt className="text-xs text-stone-500">Reposts</dt>
            <dd title={repost.reason}><Badge variant={repost.variant}>{repost.label}</Badge></dd>
          </div>
        )}
      </dl>

      {job.jobUrl && (
        <a href={job.jobUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-sm font-medium text-teal-600">
          Open job posting <ExternalLink className="h-3.5 w-3.5" />
        </a>
      )}

      {job.descriptionIncomplete && <p className="text-sm text-amber-800 dark:text-amber-300">The ad's full text was not available when you kept it, so this copy is incomplete.</p>}
      {(chips.length > 0 || textCheck) && (
        <div className="space-y-1" data-testid="ad-text-labels">
          <h4 className="text-xs font-semibold uppercase tracking-wide text-stone-500">Ad text labels</h4>
          <div className="flex flex-wrap gap-1">
            {chips.map((c) => <Badge key={c.label} variant="derived">{c.text}</Badge>)}
            {textCheck && <span title={textCheck.reason}><Badge variant="derived">{textCheck.text}</Badge></span>}
          </div>
          <p className="text-xs text-stone-500">{LABELS_NOTE}</p>
        </div>
      )}
      <JobDescription text={job.description} />

      <ManualJobSection job={job} onJobUpdated={onJobUpdated} apiAvailable={apiAvailable} />
      {includeLedgerTools && <PasteDescriptionBox job={job} apiAvailable={apiAvailable} onServerAdChanged={onServerAdChanged} />}
      {includeLedgerTools && <EmployerRefreshBox job={job} apiAvailable={apiAvailable} onServerAdChanged={onServerAdChanged} />}

      {showScores && (
        <>
          {/* One score (owner decision 2026-12-01): the job-ops fit score, its reason and the list position come first. The old Fit Score, its priority and
              apply chips and the P3 value are not in the header: the old number and breakdown are collapsed below, the P3 value is collapsed in
              FitAssessmentSection. */}
          <FitAssessmentSection job={job} rankingNote={adjustmentNote} />
          <MatchSection job={job} />
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            {manyUnknownMustsLabel(job) && <Badge variant="default">{manyUnknownMustsLabel(job)}</Badge>}
            {adNotReadLabel(job) && <Badge variant="default">{adNotReadLabel(job)}</Badge>}
            <EngineShadowBadge shadow={job.engineShadow} />
          </div>
          <ConfidenceNote job={job} />
          <div>
            <h4 className="mb-1 text-xs font-semibold uppercase tracking-wide text-stone-500">Matched skills</h4>
            <SkillChips skills={job.matchedSkills} />
          </div>
          {unmatchedRequirements.length > 0 && (
            <div>
              <h4 className="mb-1 text-xs font-semibold uppercase tracking-wide text-stone-500">Ad requirements with no word match in your profile</h4>
              <SkillChips skills={unmatchedRequirements} variant="missing" />
              <p className="mt-1 text-xs text-stone-500">These are written in the ad. The check compares words only, so a requirement you meet in other words is listed too; it is not a verdict.</p>
            </div>
          )}
          {unsplit.length > 0 && (
            <div>
              <h4 className="mb-1 text-xs font-semibold uppercase tracking-wide text-stone-500">Not matched to your profile</h4>
              <SkillChips skills={unsplit} variant="missing" />
              <p className="mt-1 text-xs text-stone-500">Word overlap only, not a verdict. Open the full details to see which are requirements written in the ad and which are your own keywords the ad does not name.</p>
            </div>
          )}
          {unnamedSkills.length > 0 && (
            <div>
              <h4 className="mb-1 text-xs font-semibold uppercase tracking-wide text-stone-500">Your key skills this ad does not name</h4>
              <SkillChips skills={unnamedSkills} variant="missing" />
              <p className="mt-1 text-xs text-stone-500">High-priority keywords from your profile that do not appear in the ad text.</p>
            </div>
          )}
          {limits.length > 0 && (
            <div>
              <h4 className="mb-1 text-xs font-semibold uppercase tracking-wide text-amber-700 dark:text-amber-400">Limits</h4>
              <ul className="list-inside list-disc text-sm text-amber-800 dark:text-amber-300">
                {limits.map((r) => <li key={r}>{r}</li>)}
              </ul>
            </div>
          )}
          <EngineShadowSection shadow={job.engineShadow} />
          {job.redFlags?.length > 0 && (
            <div>
              <h4 className="mb-1 text-xs font-semibold uppercase tracking-wide text-red-600">Red flags</h4>
              <ul className="list-inside list-disc text-sm text-red-700 dark:text-red-400">
                {job.redFlags.map((f) => <li key={f}>{f}</li>)}
              </ul>
            </div>
          )}
          <details className="space-y-2 rounded-lg border border-stone-200 p-3 dark:border-stone-800" data-testid="old-score-breakdown">
            <summary className="cursor-pointer text-xs font-semibold uppercase tracking-wide text-stone-500">Old Fit Score breakdown (not used for ranking)</summary>
            <p className="text-xs text-stone-500">The list is ranked by the job-ops fit score above. This is the earlier keyword-based score, kept for reference.</p>
            <FitScore score={job.matchScore} label={job.matchLabel} reasons={job.insufficientReasons} size="lg" />
            <ScoreBreakdown breakdown={job.scoreBreakdown} />
            {positiveReasons.length > 0 && (
              <div>
                <h4 className="mb-1 text-xs font-semibold uppercase tracking-wide text-stone-500">What the old score counted</h4>
                <ul className="list-inside list-disc text-sm text-stone-700 dark:text-stone-300">
                  {positiveReasons.map((r) => <li key={r}>{r}</li>)}
                </ul>
              </div>
            )}
          </details>
        </>
      )}

      {job.keptByUser === true && <KeptRescoreButton job={job} onJobUpdated={onJobUpdated} disabled={!apiAvailable} />}

      {/* One "AI Tools" section: the document actions on top, the AI tabs below. Where the tabs are not offered (the drawer) the
          section holds the document actions alone, so nothing is lost and the heading is the same. */}
      {showAiTabs && <JobAIToolsPanel job={job} onJobUpdated={onJobUpdated} documents={documents} />}
      {!showAiTabs && documents && <AiToolsSection documents={documents} />}

      {includeContacts && <RelatedContactsPanel job={job} onJobUpdated={onJobUpdated} />}
      {includeTracker && <ApplicationTrackerPanel job={job} onStatusChange={onStatusChange} />}
    </div>
  )
}
