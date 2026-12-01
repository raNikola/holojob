import { fitBandCounts } from './fitTier.js'
import { isClosedAd } from './jobHistory.js'

/** One line for the end of a full pipeline run, from the summary python/run_pipeline.py returns. */
export function describeRun(summary, jobCount, scoredJobs = null, minFitScore = null) {
  if (!summary) return `Pipeline complete: ${jobCount} jobs scored, resumes generated`
  const parts = [`${summary.discovery?.deduped ?? jobCount} discovered`]
  const providers = Object.entries(summary.discovery?.providerCounts || {}).filter(([, n]) => n > 0)
  if (providers.length) parts[0] += ` (${providers.map(([k, n]) => `${k} ${n}`).join(', ')})`
  if (summary.enrichment?.enrichedShare != null) parts.push(`${Math.round(summary.enrichment.enrichedShare * 100)}% read by the model`)
  const sc = summary.scoring
  if (sc) {
    parts.push(`${sc.jobs} scored`)
    // The job-ops fit counts (owner decision 2026-12-01). Without the scored rows the line says nothing about them; without Settings minFitScore
    // it gives the scored count only, never a recommended count on a guessed line.
    if (Array.isArray(scoredJobs)) {
      const fit = fitBandCounts(scoredJobs, minFitScore, (j) => !isClosedAd(j))
      parts.push(Number.isInteger(minFitScore)
        ? `Recommended ${fit.recommended} · below minimum ${fit.belowMin} · not scored ${fit.notScored}`
        : `Fit score on ${fit.scored} · not scored ${fit.notScored}`)
    }
    if (sc.hardCapped) parts.push(`${sc.hardCapped} capped by a hard rule`)
  }
  // The AI budget gate refused enrichment (or it was skipped): the scores stand, read without the ad facts.
  if (summary.quality?.reduced) parts.push(`REDUCED QUALITY (${summary.quality.reason})`)
  return `Pipeline complete: ${parts.join(', ')}; resumes generated`
}
