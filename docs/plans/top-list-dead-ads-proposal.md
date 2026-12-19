# Proposal: dead LinkedIn ads in the top 200 (2026-12-19)

A proposal only. No ranking behaviour changes. The figures are the recorded ones of 2026-12-14 (DECISIONS, "Automatic expiry check"); run
`scripts/audit-top-list.js` for today's.

## What is known

- Of 198 window ads, 41 could be checked for "gone" (Lever 35, builtin.com 5, Workable 1) and 157 could not, **133 of them LinkedIn**; of 7 Saved and Keep ads, 2.
- Search-based sources never expire on their own; an ad that stops being returned leaves only when the Active period (`activeWindowDays`, 14) passes.
- Dismiss already takes an ad out of the window at once and the next ranked ad fills the place (owner decision 2026-12-14).
- How many of the 200 are really dead is **not measured**. None of the options below has a measured effect yet.

## Options

| Option | What | Expected effect | Cost and risk |
| --- | --- | --- | --- |
| A. Measure first (recommended) | Run the audit; then open 30 LinkedIn window ads by hand, 10 from each of three age groups, and count the closed ones | Gives the dead share and whether age predicts it | About 15 minutes of the owner's time; no code, no request from the server |
| B. Age weight | `rankWeightAdAge` above 0 (Settings > Job search > List order adjustments; now 0): points off per 30 days of age, order and window cut only | Older ads make room for newer ones. Helps only if dead ads are old; `datePosted` of LinkedIn can be renewed by a repost (16 % of its ads) | No code. A setting, reversible. It also pushes down old ads that are still open |
| C. "Gone" beside Dismiss | One click that dismisses and records "was closed" | The same place in the window is freed as with Dismiss today; the gain is data (which sources and ages die), and it cannot be mistaken for "not interesting" | Small code (a reason on the state). A new product action |
| D. Demote ads the latest searches no longer return | Points off, or a mark, for a LinkedIn ad not returned for N days | Unknown: a capped or rate-limited search also leaves live ads out, so this is a hint, never a closure | Medium code; a new ranking rule that would need the measurement of A first |
| E. Ask LinkedIn's guest page | What career-ops does (`liveness-api.mjs`, `classifyLinkedInPosting`: closed banner and no apply control; 3.5 s between requests; `uncertain` otherwise) | The only option that would close dead LinkedIn ads automatically | Automated requests to LinkedIn, which its terms do not allow; Holojob's one probe got a 429 and the recorded decision is not to ask. 133 ads is about 8 minutes per pass. Risk of the server's address being blocked for the searches too. **Not recommended** |

`career-ops/liveness-core.mjs` itself holds page-text patterns ("no longer accepting applications" and many more) for pages already fetched; Holojob's expiry check
already follows its two-signal caution for the sources it asks.

## Recommendation

A, then B with a small weight if old ads turn out to be the dead ones; C if Dismiss is being used for both meanings. Not E.
