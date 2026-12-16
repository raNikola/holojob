/**
 * One revision per domain (owner decision 2026-12-16): the browser asks `/api/jobs/revisions` and refreshes ONLY the domains whose name moved since it last looked.
 *   list          the ads, Settings, the mutes          -> the Jobs list reads its pages again (its own `revision` check still guards a page in flight)
 *   state         statuses and Keep                     -> `refreshJobState`
 *   applications  the tracker and its settings          -> `refreshApplications`
 *   owner         the owner's notes, links, outreach..  -> `refreshOwnerData`
 *   profile, intelligence  the candidate documents       -> `hydrateCandidate` of that domain (only when the server holds them)
 * A note changes `owner` and nothing else, so another browser refetches only the owner rows. The first look has nothing to compare with and refreshes every domain once.
 * If the server cannot say (an old server, the demo), every domain is refreshed as before. No delta-sync: a changed domain is read whole.
 */
export const DOMAINS = ['list', 'state', 'applications', 'owner', 'profile', 'intelligence']

let seen = null

/** For tests. */
export function resetDomainRevisions() {
  seen = null
}

export async function readRevisions(fetchFn = globalThis.fetch) {
  try {
    const res = await fetchFn('/api/jobs/revisions')
    const json = await res.json().catch(() => null)
    return res.ok && json?.ok === true && json.revisions ? json.revisions : null
  } catch {
    return null
  }
}

/**
 * `handlers` = { list, state, applications, owner }, each an optional function. Resolves to the domains it refreshed.
 */
export async function refreshChangedDomains(handlers, { fetchFn } = {}) {
  const now = await readRevisions(fetchFn)
  const changed = now ? DOMAINS.filter((d) => !seen || seen[d] !== now[d]) : [...DOMAINS]
  if (now) seen = now
  await Promise.all(changed.map((domain) => handlers[domain]?.()))
  return changed
}
