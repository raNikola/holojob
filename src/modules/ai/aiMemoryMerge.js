// The shape of AI Memory and how it grows: lists that only take new items. Shared by the browser and the server store (the import is a union, so nothing is ever dropped).
export const MEMORY_LISTS = [
  'careerGoals', 'preferredCompanies', 'preferredIndustries', 'avoidIndustries',
  'identifiedWeaknesses', 'identifiedStrengths', 'recommendedSkills', 'applicationLessons', 'interviewLessons',
]

export function getDefaultMemory() {
  return { ...Object.fromEntries(MEMORY_LISTS.map((key) => [key, []])), updatedAt: null }
}

const itemKey = (item) => (typeof item === 'string' ? item.toLowerCase().trim() : JSON.stringify(item) ?? '')

/** The items of `arr` followed by those of `items` that it does not hold yet. */
export function dedupeAppend(arr, items) {
  const set = new Set((arr || []).map(itemKey))
  const out = [...(arr || [])]
  for (const item of items || []) {
    const key = itemKey(item)
    if (key && !set.has(key)) {
      set.add(key)
      out.push(item)
    }
  }
  return out
}

/** `memory` with what one AI feature's answer adds. Pure; the same call twice adds nothing the second time. */
export function applyFeature(memory, featureId, result) {
  const next = { ...memory }
  const add = (key, items) => { next[key] = dedupeAppend(next[key], items) }
  if (featureId === 'jobAnalysis') {
    add('identifiedStrengths', result.strengths)
    add('identifiedWeaknesses', result.missingSkills)
  }
  if (featureId === 'skillGap') add('recommendedSkills', result.highImpactSkills)
  if (featureId === 'careerStrategy') {
    add('careerGoals', [result.careerDirection].filter(Boolean))
    add('recommendedSkills', result.recommendedCertifications)
  }
  if (featureId === 'applicationStrategy') add('applicationLessons', result.recommendedChanges)
  if (featureId === 'interviewPrep') add('interviewLessons', result.revisionTopics)
  return next
}

/** How many items `incoming` would add to `held` (a union), list by list, summed. */
export function countAdditions(held, incoming) {
  return MEMORY_LISTS.reduce((n, key) => n + dedupeAppend(held?.[key], incoming?.[key]).length - (held?.[key]?.length ?? 0), 0)
}

export const mergeMemories = (held, incoming) => ({
  ...held,
  ...Object.fromEntries(MEMORY_LISTS.map((key) => [key, dedupeAppend(held?.[key], incoming?.[key])])),
})

export const sameLists = (a, b) => MEMORY_LISTS.every((key) => (a?.[key]?.length ?? 0) === (b?.[key]?.length ?? 0))
