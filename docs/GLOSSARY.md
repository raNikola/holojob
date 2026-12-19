# Holojob - Glossary

Terms used in [CLAUDE.md](../CLAUDE.md), [ARCHITECTURE.md](ARCHITECTURE.md), [redesign/DECISIONS.md](redesign/DECISIONS.md)
and [redesign/ENGINE_CONTRACT.md](redesign/ENGINE_CONTRACT.md). The redesign terms (Fit, requirement, evidence, gate,
...) describe the planned engine; the current pipeline terms (enrichment, fit judgement, ledger, role track, cap)
describe what runs today.

## Terms

**Bucket** - The outcome of the gates for one posting: Apply, Check first or Blocked. A bucket is never a number and
never changes Fit. See Gate.

**Canonical competency** - An entry in a role family's fixed competency list (for example "stakeholder management" for
Product). Posting requirements are mapped to canonical ids so the same skill is the same id in every ad.

**Cap** - A rule in code that limits a score no matter what else is true, for example an off-track role capped at 50 or
a visa the candidate lacks. Caps live in `scorer.py`, never in prompts, and never hide a job.

**Confidence** - How much of a result rests on verified evidence instead of unknowns. UNKNOWN requirements and unverified
quotes lower it; below a threshold the label becomes "Incomplete".

**CV coverage** - The second score, next to Fit: how much of the posting's requirements the current CV shows (as opposed
to what the candidate's whole history could show). Computed with CV tailoring in Phase 4.

**Enrichment** - The LLM step that reads each ad, without ever seeing the candidate, and stores facts on the job
(`llmFacts`): work mode, role track, seniority, years, must-haves, country, visa text. It never scores.

**Evidence item** - One piece of the candidate's own text the engine may cite: a role description, a project, an example
or a confirmed fact, with its source, period and strength.

**Evidence strength (0-4)** - How strong an evidence item is: 0 none, 1 claim (listed), 2 contextual (mentioned in a
role), 3 demonstrated (described as work done), 4 demonstrated with a measurable outcome. Credits per level are code
constants.

**Fit** - The first score: how well the candidate's evidence covers the posting's requirements, 0-100, computed
deterministically by code. It replaces keyword overlap as the basis of ranking once shadow mode has been checked.

**Fit judgement** - Today's opt-in LLM step (`run_scoring.py --judge`) that compares an ad with a digest of the candidate
and returns a fit category; code turns the category into a small adjustment. Not the same as Fit.

**Gate** - A yes/no condition of a posting checked against the candidate: work authorization or sponsorship, location or
remote, language, salary floor, role family. Gates decide the bucket, not points.

**Ledger** - `data/jobs/job_history.json`: per job id, when it was first and last seen, whether it closed, a snapshot of the
job and its enrichment facts. It survives the discovery file being rewritten every run.

**MET / PARTIAL / MISSING / UNKNOWN** - The status of one requirement: MET (evidence shows it), PARTIAL (evidence covers
part of it), MISSING (checked and absent), UNKNOWN (the profile cannot settle it). UNKNOWN is never treated as MISSING:
it is excluded from the coverage denominator, counted separately and turned into a question.

**Provisional competency** - A requirement that matches no canonical competency. It gets a deterministic temporary id and
is scored immediately; the user confirming it only promotes it into the permanent dictionary.

**Requirement** - One thing a posting asks for (a skill, experience, domain, language, ...) with its importance (must,
preferred, nice) and a verbatim quote from the ad.

**Role family** - A group of related roles (Product, Engineering, Design, QA, Data, ...) that holds title synonyms for
search, the role gate and, later, prompt variants for CVs and cover letters. A mismatch caps Fit. The candidate chooses one in the profile
(`basicProfile.roleFamily`); none is assumed, so with none chosen the role gate is unknown.

**Role track** - The enrichment fact that says what kind of work a job is (`product_management`, `product_ownership`,
delivery, ...). Today's scorer caps a job at 50 when its track is not one the candidate's role family accepts
(`src/data/roleFamilies.json`); with no role family chosen in the profile, no job is capped for its track.

**Shadow mode** - Running the new Fit next to the current `matchScore` and showing both, while the new one changes no
ranking, label or priority until the owner has compared them on real runs.

- **Blocked:** a verdict (never a number) for an ad the candidate cannot take: sponsorship refused with a quote, a required language the profile lacks with a quote, a place outside `allowedLocations`, a required security clearance or US status. `blockedFrom` keeps the unblocked verdict. Code: `blocking.py`.
- **Engine fill:** the paid step that gives an ad its evidence-engine answer (`engine_missing.py`). In Re-scrape it runs only when Settings > AI budget allow it (`allowEngineFill`). An ad without a current answer says "Ceiling not evaluated".
- **Fit tier:** the three coarse groups of the Jobs list: Strong fit (70+), Possible fit (55-69), Weak fit (below 55 or a Skip verdict). No order claim inside a tier. `src/modules/jobs/fitTier.js`.
- **Re-scrape:** the manual run that does the whole intake of new ads: discovery, reading, matching, engine fill, scoring, under one run budget. It does not depend on the automation switch.
- **Reading:** the enrichment of an ad into `llmFacts`; the sponsorship and language blocks apply only to read ads ("Ad not read" otherwise).
- **Role class (retired 2026-12-10):** the Fit 3 class of an ad's responsibilities (target, adjacent, other). No longer asked, stamped, read, filtered or shown; old answers stay in `data/cache/fit3.json` as history.
- **Run limit:** the one per-run limit (USD and distinct ads) of Re-scrape's paid steps, set in Settings > AI budget. A limit is a stop point: the run is shown "Completed, N ads waiting".
- **Unconfirmed:** the state of an eligibility fact (work authorization, language, clearance, location) that the ad does not settle with a quote; a flag beside the score, never a block.
- **Stale:** an ad with no sighting for 30 days and at least 3 proven runs of its source and search since. A flag only: nothing is deleted. It leaves Active unless the owner has worked on it, and stays in All. See `docs/DECISIONS.md` (S5f).
- **Cancelled run:** a Re-scrape the owner cancelled before its import commit point. It saves only the ads it validly collected and changes nothing else: the list is not rebuilt, no ad is held, absent, closed or Stale, no proven run is recorded, and scoring is skipped. See `docs/DECISIONS.md` (S6).
- **Fit variants (names in the code, TD-16, 2026-12-16; read from the module headers, no rename done):** `fit3` / `classify_new.py` = the Fit 3 role classification of an ad's responsibilities (retired 2026-12-10, see Role class); its answers live in `data/cache/fit3.json`. `fit_assess.py` = the P3 fit assessment (six criteria rated from closed lists, mapped to Excellent / Strong / Possible / Weak / Irrelevant); retired as a paid step 2026-12-01, only its stored answers (`data/cache/fit-assessments.json`) and the "Old P3 assessment" stamp for Job Details remain. `jobops_fit.py` = the job-ops fit score, the one paid scoring path that orders the Jobs list since 2026-12-01 (the model's own number is the order, an owner-decided exception to "the model marks facts"). `fit21` (`python/match_engine/fit21.py`) = Professional Fit 2.1, **shadow only**: separate signals that reach no `matchScore`, verdict, priority or order.
- **The three job files:** `data/jobs/discovered_jobs.json` = what discovery found in its last run (rewritten every run; a closed ad stays 14 days); `data/jobs/scored_jobs.json` = the same ads with their scoring; `data/jobs/job_history.json` = the ledger (first and last seen, closed, snapshot). Since stage 7 of the SQLite migration the database is the only store (`docs/redesign/SQLITE_MIGRATION_PLAN.md`); these names live on in the code and in old files.
- **`applied_manually` (legacy status value):** the old browser-side mark of an applied ad. Applied has one truth, the application store (a non-voided application is Applied, a voided one is not; owner decision 2026-12-16); the legacy mark counts only for an ad the store does not know yet. The Jobs list shows it as the teal "Applied" tag; the server refuses it as a status (`job-state-store.js`).
