// What the watchlist screen says about a company's LinkedIn id and boards, in words (no ad text here, only codes the server stored).

const LINKEDIN_STATUS = {
  verified: (l) => `id ${l.id} (${l.displayName}), verified against ${l.jobsSeen} of its ads: used by Re-scrape`,
  unverified: (l) => `a company named like this exists (id ${l.id}) but none of its ads could be checked: not used`,
  mismatch: (l) => `the id ${l.id} found by name shows ads of another company: not used`,
  ambiguous: () => 'several companies carry this name: no id was chosen, nothing is searched',
  not_found: () => 'no company of this name was found: nothing is searched',
  rate_limited: () => 'LinkedIn answered 429 (too many requests): nothing was stored, look up again later',
  failed: () => 'LinkedIn could not be reached: nothing was stored',
}

/** One line about the LinkedIn id of a watched company. */
export function linkedinLine(company) {
  const l = company?.linkedin
  if (!l) return 'not looked up yet'
  return (LINKEDIN_STATUS[l.status] || (() => 'unknown state'))(l)
}

/** One line about the boards of a watched company: each board that answered, with whether its name matched the company. */
export function boardLine(company) {
  if (!company?.resolvedAt) return 'not looked up yet'
  const boards = company.boards || []
  if (boards.length === 0) return 'none found under a name-derived slug (Greenhouse, Lever, Ashby)'
  return boards
    .map((b) => `${b.platform}/${b.slug} (${b.postings} postings, ${b.nameMatch === true ? 'name matches' : b.nameMatch === false ? 'name differs: check it' : 'name not confirmed'})`)
    .join('; ')
}
