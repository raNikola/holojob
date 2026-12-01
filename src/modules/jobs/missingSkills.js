// What `missingSkills` really holds (python/job_scoring/dimensions/skill_match.py `score_skill_match`), so Job Details can label each half truthfully
// (owner decision 2026-12-01; the old single heading "Not mentioned in this ad" was wrong for the first half):
//   1. the ad's own stated requirements (`llmFacts.mustHaves`) that the word-overlap check found no match for in the profile: written in the ad;
//   2. the profile's high-priority keywords the ad text does not contain.
// Display only. Nothing stored changes: tailoring, the AI context and the findings store still read the one list.

/**
 * `{ unmatchedRequirements, unnamedSkills, unsplit }`: the first half is told by membership in the ad's stated requirements. Where the ad's read (`llmFacts`)
 * is not on the row (the list's quick view carries none) and the ad was read, the halves cannot be told apart: everything is `unsplit`, never guessed.
 */
export function splitMissingSkills(job) {
  const missing = Array.isArray(job?.missingSkills) ? job.missingSkills : []
  const factsKnown = job?.llmFacts !== undefined || job?.aiEnrichment === 'missing' // an unread ad has no stated requirements: all of it is the keyword half
  if (!factsKnown) return { unmatchedRequirements: [], unnamedSkills: [], unsplit: missing }
  const stated = new Set((job?.llmFacts?.mustHaves || []).filter((r) => typeof r === 'string'))
  return {
    unsplit: [],
    unmatchedRequirements: missing.filter((s) => stated.has(s)),
    unnamedSkills: missing.filter((s) => !stated.has(s)),
  }
}
