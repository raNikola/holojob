# Holojob - Roadmap

Principles: [redesign/DECISIONS.md](redesign/DECISIONS.md). Later decisions and the history of what was built: [DECISIONS.md](DECISIONS.md) (the roadmap keeps no history). Current-state audit: [redesign/PHASE0_AUDIT.md](redesign/PHASE0_AUDIT.md). Engine contract: [redesign/ENGINE_CONTRACT.md](redesign/ENGINE_CONTRACT.md). Terms: [GLOSSARY.md](GLOSSARY.md). How the system works today: [ARCHITECTURE.md](ARCHITECTURE.md).

This is the only phase list; DECISIONS.md, CLAUDE.md and the README link here.

## Status at a glance

As of 2026-11-23. The deployed image is built from `4a64657` (tag `release-20261123-rescrape-intake`), the tip of `main` that day; the owner deployed it on 2026-11-23. Everything merged before it is in that image (an inference from the commit history; the owner named the 2026-11-23 items).

| State | Items |
|---|---|
| **Built and deployed** (in `main`) | Phase 0 audit; Phase 1 steps 1-8c (engine in shadow); scoring 1.7 (a Fit 3 target role class is on-track); the owner's kept and applied ads stay in every scoring run; automatic backups with the save guard; display labels; role classification of new ads; Re-scrape does the whole intake of new ads in one manual run under one budget set in Settings; three fit tiers in the Jobs list; Activity screen; per-source switches; application tracker (store, Board, Statistics); profile import (S0-S4, S6, S7); Phase 4 protections (fact gate, identifier redaction, confirm); delete for hand-entered jobs |
| **Built, not merged** | On `list-cleanup` (not deployed), among others: regional rules (US on-site excluded, support needed outside the profile's rights), search-site switches, the ad-text option, the company watchlist and user-signal logging with its report (2026-12-02, [DECISIONS.md](DECISIONS.md)); Jobs list ranked by P3 core coverage, different track demoted, not-assessed below assessed (2026-12-01, [DECISIONS.md](DECISIONS.md)); needs a Re-score to stamp `fitCoverage`. Also unmerged: `scoring-16-held` (a scoring 1.6 package that failed its pre-registered guard: held, not deployed, kept as a record) |
| **Next** | Jobs list relevance (owner, 2026-11-28): Strong 50-150 (max 200), Active about 500-700, through a two-stage selection (cheap first stage, then an AI professional-fit assessment that decides the category; Blocked gates stay). Plan being written; the approach and categories are not decided ([DECISIONS.md](DECISIONS.md), 2026-11-28 entry). Other open items below |
| **Later** | Wave 7 S5 LinkedIn data ZIP (waits for the owner's real file); application tracker: Closed panel, follow-up nudges, CSV import of past applications; watched companies from a pasted URL; Phase 2 questionnaire and ask-user loop; Phase 4 interview prep from requirement statuses and market report; Phase 5 feedback loop; list under "Later, deferred and ideas" |

| Phase | Scope | Status |
|---|---|---|
| 0 | Audit and engine contract | Done |
| 1 | Scoring core: requirements with quotes, evidence index, matcher, Fit and gates, shadow mode | Steps 1-8c built; acceptance criteria below not confirmed by the owner. Stable requirement ids: seed, report, audit tool and mapping in extraction built; version split (`evidenceVersion`, `answersVersion`) built with competency memory M1; the verdict cache per competency and local embeddings are not built |
| 2 | Evidence profile: questionnaire, AI prefill, ask-user loop | Partly built: confirmed-facts store v2 with `record_answer` and `revoke` (`python/job_scoring/confirmed_facts.py`); no caller outside the module, no route or UI (verified by grep), so nothing writes it yet. The cross-ad question queue (M9, M10) is parked (owner, 2026-11-14) |
| 3 | Application tracker | Built: store with event history, Job Details tracker, Board, Statistics, All records, Settings > Applications. Not built: Closed panel (`stageRegistry.js` names it, no component renders it), removal of the legacy `applicationTracking` field, nudges, CSV import, several contacts. Plan: [redesign/TRACKER_PLAN.md](redesign/TRACKER_PLAN.md) |
| 3b | Sources as user configuration | Built: `data/config/sources.json`, on/off per source, the one-run "Skip LinkedIn" was removed from the app 2026-12-09 (a run uses the Settings switches; a sources page is planned). Not built: watched companies from a pasted URL (a watchlist built from a name and a star exists since 2026-12-02, on `list-cleanup`, not deployed; providers still read `companies/*.json` plus the harvested and watched boards); the `serbia` provider group is still the default (`run-discovery.js`, `run-rescrape.js`, `api-handler.js`). Spec: [redesign/SOURCES_SPEC.md](redesign/SOURCES_SPEC.md) |
| 4 | Interview prep, tailoring behind a fact gate, market report | Protections built (fact gate, redaction, confirm, draft-then-accept cover letter, verdicts checked on attach). A browser "Generate Interview Prep" tool exists (`JobAIToolsPanel.jsx`); interview prep from requirement statuses and the market report are not built (not verified beyond a code search) |
| 5 | Feedback loop: conversion by channel and band | Planned |

## Open items

- **List cleanup, owner decisions of 2026-12-05:** built, not deployed (DECISIONS, same title). Open owner question: 30 "City, XX" rows with an ambiguous code on other boards.
- **US-resident remote ads, conditional clearance, protected-first paid order, one posting one row (2026-12-05, second set):** built, not deployed. Open owner questions: DECISIONS "Blocking, paid order and duplicates, second set of 2026-12-05".
- **Held clearances, "able to obtain", pay once, the lost remote flag (2026-12-06):** built, not deployed. Open owner questions: DECISIONS, same title.
- **Reading gate by the job-ops score, roleClass audit, blocking cleanups, job-ops profile completion (2026-12-06):** built, not deployed; the paid re-score ran (all 3,316 ads, $1.449). Details and numbers: DECISIONS, same title. Open: apply the answers with a Re-score.
- **Matching (percentage and bands) built 2026-12-09, not deployed.** Passed the pre-registered criteria. Owner to do: push, build, run `scripts/import_qualification_reads.py --apply` (no call), turn on Matching in Settings > AI budget, Re-scrape. The 90 / 65 thresholds are editable in the Jobs page's List options. Details: DECISIONS, "Matching passed acceptance and is built".
- **Reading ceiling, December spend breakdown, free pre-scoring gate measured (2026-12-08):** ceiling built, then replaced on 2026-12-09 by the walk down the rank; paid answers of job-ops, classification and reading are journaled per call, so a killed run does not pay again; no repeat-payment bug found; the gate was measured only. Hand-entered Applied, Saved and Keep ads go through every paid step, in the first pass. Details: DECISIONS, same title.
- **Settings reorganised and System > Updates (2026-12-09), built on list-cleanup, not deployed.** Eight categories (General gone; four dead sections removed; the two migrations merged into Data migration, kept because the job list is still in the browser); Updates checks the pinned direct dependencies against PyPI and npm (manual, or automatic every 1 to 90 days, default 3; information only). Owner to do: build (the Dockerfile now copies `requirements-jobdrop.txt`). Details: DECISIONS, "Settings reorganised and System > Updates".
- **Jobs module reorganised (owner brief 2026-12-09):** built on list-cleanup, not deployed. Jobs = list only; Pipeline tab (strip, Run full pipeline, Process pending jobs, Recalculate scores, imports, read-only limits; fixed run buttons with a status line and Cancel; no one-off source choice, a run uses the Settings switches); one shared definition of the counts (the Active list, six categories, filtered number apart); Analytics in four groups; Activity cards with run type and outcome filters; the old browser Run Full Pipeline and the Fit judgement card removed (backend routes kept, see DECISIONS). The Jobs list is held above the screens (read once at page load, Refresh, end of a run; filters kept) with loaders for the first load and for a filter change (DECISIONS, "Jobs list held above the screens"). Owner to do: push, build, try Process pending jobs on a small limit. Details: DECISIONS, "Jobs module reorganised".
- **Applied leaves Active, page box, runs without discovery, outcome rule, scoring speed (owner brief 2026-12-09):** built on list-cleanup, not deployed. Applied ads (non-voided application or `applied_manually`) are in History and no longer in the Active list or its counts (the paid steps still read them and they still go first); one page box (`max-w-6xl`) at the shell with a single opt-out for the Jobs list and Applications; Process pending / Recalculate runs show no empty Numbers, Sources, Ledger effect or Staging and their live panel names the step; "OK with warnings" only when something failed; the scoring pass is faster with identical rows. Details and numbers: DECISIONS.md, "Applied leaves Active, page box, ...".
- **Applied tag and app-wide toasts (owner brief 2026-12-09):** built on list-cleanup, not deployed. `applied_manually` shows as "Applied" in a teal tag (stored value unchanged). One toast API (`context/ToastContext.jsx`: `useToast`, `Notify`, `useStickyToast`) and one stack replace the per-screen toasts and about 60 inline Alert notices; the run in progress is a persistent toast with a Pipeline link. Details and what stayed inline: DECISIONS.md, "Applied tag and app-wide toasts".
- **Source control (owner brief 2026-12-10), built on list-cleanup, not deployed:** Watched companies as a table with board health (Quiet apart from Failed) and Re-probe; several links and starter packs at once; six more ATS (Recruitee, Breezy, BambooHR, Pinpoint, Personio, Teamtailor); Mute / Unmute company (hidden from Active and every paid step, protected ads stay); per-source analytics (Settings > Sources); eleven aggregator feeds, shipped off. Owner to do: build, then read Source analytics before switching a feed on. Not exercised live (no network call was made). Details: DECISIONS.md, "Source control".
- **Protected ads first and visible (2026-12-08):** Applied, Saved and Keep ads go first in classification and reading; every Re-scrape lists on Activity the ones it left unscored, unclassified, unread or without an engine answer, with the reason. Built on list-cleanup, not deployed. Not covered: the full pipeline (no Activity record). Details: DECISIONS, same title.
- **Level-only clearance lines, same-location copies, nationality and residence (2026-12-06, second set):** built, not deployed. Edge cases decided by Code under the standing rule in `CLAUDE.md`; list in DECISIONS, same title.
- **"Rounds off your profile" is optional (2026-12-04):** built, not deployed; the HDI, ÖGK, Mendo and second Siemens Healthineers ads are an open owner question (DECISIONS, same title). The English TDK-Micronas case is decided (second round, decision 1).
- **NOT EVIDENCED no longer lowers a score (2026-12-05):** built, not deployed; the engine ceiling counts CONTRADICTED only. The stored rows change at the next local re-score (DECISIONS, same title).
- **Blocking corrections (2026-12-04):** built, not deployed (decisions 5, 6, 7, 9). Open owner questions: DECISIONS "Blocking rules corrected".
- **Blocking, second round (2026-12-04):** built, not deployed (decisions 1-5 and the US state code fix). Open owner questions: bare fluency wording, borderline residence and restriction wordings (DECISIONS "Blocking, second round").
- **Blocking, third round (2026-12-04):** built, not deployed (language demands under a mandatory heading; required "and/or ... and" lists). Open owner questions: generic profile headings, non-English ads, the Analytics "Recommended" card, hidden recommended copies (DECISIONS "Blocking, third round").

### 0. Re-scrape follow-up, built on list-cleanup 2026-12-02, not deployed

- **Built:** the US LinkedIn search kept whole (`noSplitLocations`); count-only LinkedIn / Stapply warnings shown in Activity; Stapply windowed by the dataset's entry time; "Serbia" as a search-only LinkedIn place (`linkedinExtraLocations`); job-ops first with the fit line (`STEP_PASSES`, `fit-line` step, `--only-ids`); "Not classified" label; extra LinkedIn searches split 11 coverage / 10 re-check / 19 by new-ad yield (`search_yield.py`), the description cap at 500, an invalid ad rejected alone, Stapply archived by age and never Stale (2026-12-03). Details: DECISIONS "Discovery follow-up after the 3 h 10 min Re-scrape" and "Re-scrape follow-up, second round".
- **Open (owner):** US searches without a working remote filter; the Stapply stale-dataset gap; hold unread ads at or above the line out of Recommended; the first run's budget goes to scoring the backlog; ranking-layer percentile mode vs the fit line.

### 1. Hard-rule gaps

- **Item 12, non-English ads.** A required-language demand is read only from a readable English text (`gates.language_text_readable`: enough words, English stop-word ratio, not cut off). An ad written in another language (a German ad, `5aaeb781`; 33 non-English rows when it was measured on 2026-11-14) has no confirmed language block. Since 2026-12-04 a verified must-have quote with a stated level does block on a non-English text (`blocking.language_state`); unread non-English ads are still not checked.
- **B2B lower priority.** Not built. `eligibility.b2b_wording` only keeps a sponsorship refusal "unknown" when the profile says B2B is available; nothing lowers the tier or order of a B2B-only ad (code search).
- **Unknown location.** A bare "Remote" or an unreadable place gives location state `unknown`: shown as a flag, never blocked, never lowers the score (`blocking.location_state`). Whether that is right for remote ads with only a region is an owner decision, not made.

### 2. Evaluation quality

- **Benchmark fit comparison (owner brief 2026-12-01): done.** All four passed on 64 labels; job-ops won (AUC 0.953, interval 0.899-0.989, positives' median percentile 0.865, precision at top 20% 0.923, $0.00087 per ad) vs P3 coverage 0.700 (`scripts/measure_bench_fit.py evaluate`).
- **List cleanup (owner-approved 2026-12-01): built on list-cleanup, not deployed.** Row tags cut to the decision-changing ones (the rest on Job Details only; the Provider column stays); Settings > AI & costs regrouped (Spend and limits, Paid steps and service tiers in one table, Models and prices and Feature toggles collapsed, health beside the provider, the browser usage card removed); role-classification dependencies reported, step unchanged (owner decides), the list options (minimum fit score, top N percent, closed/expired switch, four adjustments) edited on the Jobs page and stored in the Settings file, Settings > AI budget regrouped (no option removed: all are read by code). See DECISIONS "List cleanup".
- **job-ops fit score orders the Jobs list (owner decision 2026-12-01): built on list-cleanup, not deployed; paid run open (owner).** `python/job_scoring/jobops_fit.py` (estimate / `--confirm` / `--import-bench`), stamped by every scoring path, `listRanking.js` orders by it, Job Details shows score and reason, Settings `allowJobopsFit` / `minFitScore`. Next (owner): import the 64 paid replies, run the capped job-ops step over Active (1403 ads waiting at the estimate, about 4 runs at the current 400-ad limit), Re-score. Since the follow-up the same day: P3 is retired and unplugged, the row shows "Fit N", the counts are recommended / below minimum / not scored / Blocked, and Active defaults to the Recommended view with an All active toggle. Owner decided the same day: Recommended / All active accepted, reading and engine fill keep the old Fit Score priority, the job-ops prompt is copied into the repo (`python/job_scoring/jobops_prompt/`, hash-checked; no clone needed). Open: the merged single call for new ads (postponed until new ads exist; since 2026-12-01 a Re-scrape asks new ads and unanswered Active ads with the same call, see below). Next (owner): merge, import, the capped run, Re-score, deploy.
- **job-ops is the single scoring path (owner brief 2026-12-01): built on list-cleanup, not deployed.** A Re-scrape scores new ads and unanswered Active ads with job-ops (`jobops` step, shared run budget, a stale answer is never re-paid); Job Details shows one score (the old breakdown is collapsed); "Not mentioned in this ad" is split into what it really holds; "Remote: No" and "Onsite, authorization needed" show "Not stated" when the ad does not say; a deterministic ranking layer (Settings weights default 0, closed switch off, percentile cut off). Owner decided 2026-12-01: weights stay 0, percentile on the adjusted score, closed switch ON by default, role-class chip off the list rows, stats cards use the same adjusted cut, CV text unchanged (no re-scoring). Open (owner): deploy; the owner adds logistics and the Holojob project to the profile later (stored answers then show Stale, a Re-scrape never re-pays them).

- **Jobs list relevance, two-stage selection (owner direction, 2026-11-28; not built).** Today Strong is 866 of 2212 (39%), because the tier is a median cut of a flat similarity sum. Decided: the targets, the two-stage direction, unknown work mode never lowers a tier, unclassified ads go to Possible, the fit call may send the profile without contact data, and term #11 stays until it is reported. Also decided (2026-11-28): the three approaches run as evaluation only; the fit call gets a structured profile without salary, location fields or raw CV; "Not read" stays; Irrelevant goes to History, Weak stays; the engine fill is paused; no cheap first stage that risks quality; one merged call (reading + classification + fit) is under investigation. Since 2026-11-30: P3 chosen and built as the production fit step (two calls: reading, then P3; Settings switches; the tier reads the fit answer). Not deployed; the first pass over Active must run before the deploy. Since 2026-11-30 also built: hand-entered jobs assessed without the reading, single-ad paths stamp the fit fields, a per-feature service tier (reading on flex), the five categories in the list, Irrelevant to History (protected ads stay), and the Fit assessment section in Job Details. Open: the owner-run first pass and deploy (order in the report). Fixed 2026-11-30: fit answers are stored with their key (the first 960 were stored without it and read as stale; `scripts/restamp-fit-keys.py` re-keys them locally), and a partial Settings save keeps every other feature's service tier ([DECISIONS.md](DECISIONS.md), "Fit answers stored without their key"). Entry: [DECISIONS.md](DECISIONS.md), "Jobs list relevance" (2026-11-28).

- **Hard vs nice-to-have requirements.** The engine splits `must` and `preferred` and weights them (`match_engine/fit.py`); the keyword score reads only `mustHaves`. What is left: the extraction can still tag a "plus if you have X" line as a must. Not measured since 2026-11-10 (not verified); the 1.x skill score still has an unused constant `MUST_HAVE_SHARE` (`dimensions/skill_match.py`), to remove or explain.
- **Low-confidence reasons only when the signal is absent.** Still needed. "Seniority not stated" comes from the model's `seniority` fact or the title (`experience_match.py`, `data_sufficiency.py`), "No strong culture signals" from a keyword match (`culture_match.py`); neither checks the source text, and there is no test for the salary-band example. Guarded by a computed signal already: "Requirements not extracted", "Short description", "Location not stated", "No keyword bank".
- Related: recalibrate `TARGET_COVERAGE` and the flat scoring dimensions ([ARCHITECTURE.md](ARCHITECTURE.md), open problems).

### 3. Step 5, server master of the job list (not blocking)

The job list still lives in the browser (`localStorage`) and the screens save the whole list; `job-state.json` v1 (Saved, Rejected, Keep) is built. Not built: the server as master of the list. Plan: [redesign/STEP5_SERVER_MASTER_PLAN.md](redesign/STEP5_SERVER_MASTER_PLAN.md). The list itself (server-side filter, sort and paging; the browser keeps only shown and worked ads), in progress on branch `jobs-list-server`: [redesign/JOBS_LIST_SERVER_PLAN.md](redesign/JOBS_LIST_SERVER_PLAN.md) (phases P0-P5, status, open items; updated at the end of every prompt of that work). `offList` rows migrate as orphans.

### 3b. Packages 1-7 (archive, measurements, filters, cost, descriptions, reposts)

Package 2 (free measurements) is done: results in [redesign/FREE_MEASUREMENTS.md](redesign/FREE_MEASUREMENTS.md) (scoring-pass cost, prompt prefixes, LinkedIn detail share, negative-filter audit); it changes no behaviour and feeds packages 3, 9, 10, 11 and 14 (the numbers they use are in the table at the top of that file).

Package 11 (prompt layout) is built: the Fit 3 lists go before the title and the ad (`fit3.LAYOUT_VERSION` 2), separate from `PROMPT_VERSION` (facts validity, unchanged, so no forced re-read). Open, owner-run and paid: the cache proof (`cachedInputTokens` above zero from the second call) and the Stage A calibration check; commands in `docs/DECISIONS.md` "Prompt layout, package 11" and the package report.

Package 3 (filter foundation and round 1) is built on `list-cleanup`: the title filter vocabulary is in Settings (`roleFilter`); ledger and filtered rows carry `companyKey`; filtered sightings no longer refresh `lastListedAt`; seniority is a label, not a drop; a title miss goes to a free-text check on the ad's text and an empty text never drops the ad; measured on the must-keep set with no ad lost (DECISIONS 2026-11-27). Package 4 (round 2 text rules: language, years, on-site only, visa, employment type) is built: all five are soft labels, none drops, 16 of 16 must-keep ads kept (DECISIONS 2026-11-27). Open: labels are not stored on the ledger yet. Package 6 (retry of empty descriptions) is built: a per-ledger-ad counter, 1 retry per scan, a total in `sources.json` (default 2, no Settings screen field yet), per-run stats, never an expiry (DECISIONS 2026-11-27). Package 12 (paste box) is built: Job Details of a discovered ad with a thin description offers a paste box; the text is stored in `data/jobs/pasted_descriptions.json`, overrides the scrape for scoring and re-scores the ad locally (DECISIONS 2026-11-27). Package 13 (refresh from the employer page) is built: the owner types the employer address, the server fetches it and shows a line diff against the scraped text (kept); Accept makes it the ad's overlay text and re-scores locally (DECISIONS 2026-11-27). Package 7 (reposts) is built: a read-only repost counter by the owner's six rules, the crosspost loser URL kept as `alsoListedAt`, SimHash as a note; 395 groups / 944 ads in the real ledger at 90 days; not shown in the UI or stored yet (DECISIONS 2026-11-27). Package 14: JobSpy pinned to 1.4.0 with a guard test; the deferred fetch re-measured at 44% of unique ads (about 5-7% of a Re-scrape) and NOT built, the owner's decision (DECISIONS 2026-11-27). Package 15 (private modes) is built: the job, cache and audit writers write 600 / 700 through `write_private_text` and narrow a wider file on its next write; the chmod of files already on disk is an owner command (DECISIONS 2026-11-27). The owner's pasted or refreshed text is now the ad text for every step (filters, ledger fingerprint, retry, enrichment, Fit 3, engine fill, repair), through one function; an earlier paste is kept as `previous`, one level (DECISIONS 2026-11-27, "One effective description"). Open: package 3's gain on the real scan is only measurable once a scan runs under the new rules (`scripts/measure_list_cleanup.py`). Built after the 2026-11-27 scan: protected (Saved, applied, Keep) closed ads stay in Active with the Expired badge; the run summary and Activity show, per source, how many title misses the text check examined and kept; `scripts/measure_list_tiers.py` measures the Active list by tier, paid steps and caps (DECISIONS 2026-11-27, "List cleanup follow-up"). Built after the second scan: each ad kept by the text check carries `textCheck` (`keptByText` / `keptNoText`), shown as a chip in Job Details and listed by `scripts/list_text_check_ads.py`; `scripts/measure_candidate_selection.py` explains why ads were or were not candidates of each paid step (DECISIONS 2026-11-27, "candidate selection"). Open: whether ledger-only Active ads get a paid pass; no backfill of the stamp.

Package 5 (failure stop) is built on `list-cleanup`: reading and the engine fill stop after 3 consecutive provider failures; a success resets the count (DECISIONS 2026-11-27).

Package 8 (p90 setting) is built on `list-cleanup`: the default `estimatedOutputTokens` is the ledger p90, 2255 (3,743 measured calls); the value stays in Settings (DECISIONS 2026-11-27).

List cleanup (2026-11-27, owner decisions in DECISIONS "List cleanup"): the package 4 text labels show in Job Details only and the repost count shows as a "Reposted ×N" badge in the list row and in Job Details, both computed on read, neither affects scoring, filtering or the number of rows; Settings > Sources has fields for the description retry total and the repost window.

Backlog rule A (2026-11-28) is built on `list-cleanup`: the ledger-only ads of the Active list that are Strong or Possible and have text are candidates of the backlog group of classification, reading and engine fill (supersedes the paid-step part of DECISIONS 2026-11-24); a bounded retry (`classifyRetries`, default 1) asks again for a class answer that anchored no class. Simulated drain: about $3.9 to $6.1 once, 8 to 13 scans with no new ads (DECISIONS "Backlog rule A"). `ApplyToJob` is a later custom source (`holycode` left `lever.json`). Not pushed, not deployed.

Package 9 (scoring pass speed) is built on `list-cleanup`: each ad is folded once in `location_text._restrictions` and `resolve_places` runs once per row; 3,586 rows identical before and after, pass 475.7 s to 291.8 s (DECISIONS 2026-11-27).

Plan and status: [redesign/PACKAGES_PLAN.md](redesign/PACKAGES_PLAN.md) (the package table there is the only status record). The owner runs each package in an interactive session ("do package N from the plan"). Built (on `list-cleanup`, not merged): the plan, the report template and the optional headless runner `scripts/run-packages` (no sandbox: what it cannot enforce is in the plan; node only through `scripts/node-sandbox`; resumes an unfinished package). Package sessions read `/srv/holojob/data` directly and write nothing there. Package reports are temporary and never committed (`.claude/package-runs/reports/`); each feature's permanent description goes into DECISIONS.md, ROADMAP.md and the feature md in its package commit. All packages are commits on the one feature branch `list-cleanup` (one worktree; runner state `.claude/package-runs/state.json` with each package's recorded tip; `scripts/run-packages --regate N` records a full-tier pass; per-package branches dropped 2026-11-26, DECISIONS). Package 1 (Archive and History) built 2026-11-26 (now on `list-cleanup`): Jobs "All" is "History" with separate Archived (not seen for the Settings period; Saved, applied and kept ads are never archived, Rejected ones are) and Expired (deadline passed or confirmed closed; an unprotected ad past its deadline leaves Active, a protected one stays with the badge) reasons, measured on the real data (DECISIONS 2026-11-26).

### 4. Owner actions

- Review the 11 of 17 CV documents that carry stale unverified-degree findings before they are used for applications.
- Rotate the OpenAI key and `li_at` (not verifiable from the repo).
- Label ads while applying: this is the path to a holdout and to a proof of the order inside a tier (the Jobs list makes no order claim inside a tier).
- Run the first real Re-scrape: set the run limit (USD and ads) and the engine fill switch in Settings > AI budget first (until then a Re-scrape spends nothing and says so), then review the result in Activity.

- **LinkedIn engine JobDrop, deferred descriptions, Stapply source (built on `list-cleanup`, not deployed, 2026-12-02):** JobDrop is the default LinkedIn engine in its own virtualenv (`linkedinEngine` = `jobspy` is the one-line rollback; the image build installs it), descriptions are read only for ads that pass the title filter and have no stored text (cap, pause and 429 stop in the discovery config), and Stapply (CC0 Parquet, queried in place with DuckDB, ledger-new ads only) is a new source with its own switch. After deploying (needs a full image build: new `.venv-jobdrop` layer and `duckdb`), run the first discovery and read Activity: the engine lines (real HTTP requests, retried 429s), the description counts, how many searches are not complete, and how many Stapply ads were new. Open: whether a first Stapply run of about 1,600 mostly US ads is wanted; a Settings screen for the discovery numbers; a re-measure of JobDrop against JobSpy with real request counts. Details: [DECISIONS.md](DECISIONS.md), "LinkedIn engine JobDrop, deferred descriptions, the Stapply source".
- **Discovery reliability (built on `list-cleanup`, not deployed, 2026-12-01):** per-search window (time since last complete + overlap), separate search states (complete / capped / rate limited / failed), one 429 retry, automatic split of a capped search within a per-run bound, harvested ATS boards, `pencil` on the Ashby list, coverage check. After deploying, run the first discovery (command in the report), then read Activity: rate-limited and capped counts, harvested boards. Run `scripts/harvest_ats_boards.py --apply` to verify and store new boards. Open: a Settings screen for the numbers (`data/config/discovery.json` today); a systematic board source (the ledger holds about 1 new board); proxies only if rate-limited searches remain after the retry. Details: [DECISIONS.md](DECISIONS.md), "Discovery reliability".

### 5. Open, cause unknown

- The warning "36 ads could not be loaded with their text" (text in `src/modules/jobs/storageNoticeText.js`, raised from `JobTextGate`). The cause is not known; do not assume it.

### 6. Carried over from the earlier roadmap, checked 2026-11-23

One status each: **open** (seen in the code or tests today), **not verified** (cannot be told from the repo, or needs private data), or **done** (listed last, removed from the open list).

**Scoring and engine**

- Gate quotes into extraction, so an ad whose requirements all resolve locally makes no matcher call: open (gate quotes are still read in the matcher call, `match_engine/matcher.py`).
- Competency memory M6, audit of `auto` links: open (no code, no commit).
- The Fit prior in production scoring: open (no prior in `scorer.py` or `fit.py`; prior 0 is a calibration setting only).
- Stage B bucket hold and unconfirmed flag in production: not verified.
- Local embeddings as a mapping step (only if the mapping proves noisy): open (`competency_mapping.py` has none; `embed()` is used by the experiment only).
- Domain transferability for a structural match outside the fixed table (carrier / shipper vs host / guest): open (`src/data/domainAdjacency.json` has no such edge).
- The neutral defaults of 58 / 60 in `culture_match.py` and `industry_match.py`: open (58 present in `culture_match.py`; the 60 not re-checked).
- `MUST_HAVE_SHARE` in `dimensions/skill_match.py`: open (the constant is defined and read nowhere).
- Ads without owner data can leave `scored_jobs.json` while the ledger keeps them open: partly built 2026-11-24. An open ad of a search source that the latest search did not return (class `absent`) is scored every run (`job_history.open_search_rows`, marked `notFoundThisRun`, free). The rest (about 3,900 on 2026-11-24: `older_key`, `unclassified`) stays unscored: open, see DECISIONS 2026-11-24 "Search-source ads the latest search did not return".
- Active period (days an absent ad stays in Active): built, Settings > AI budget > "Jobs: Active list ..." (`activeWindowDays`, default 14, whole days 1 to 365).
- The owner fills Profile > Work authorization (countries, B2B) and re-scores: not verified (private data).

**Discovery and Infostud**

- Infostud snapshot switch (`SNAPSHOT_AFTER_PROOF` in `job_history.py`): open (False, so Infostud stays "unclassified"; the same fact covers "stays unclassified until its fetch coverage is measured").
- Run record lacks scored, closed, missing and expired counts: open (`run_log.py` docstring).
- Infostud description repair: dry run, `--apply` decision, Re-score: not verified (private data).
- A run with every source skipped is held by a caller that does not pass `require_usable`: open (the default is False in `importer.py`).
- Hand-edited `appliedRuns` double count: open (strict xfail in `tests/python/test_filtered_ads.py`).
- Pre-S6 `--backfill-filtered` double count: not verified.
- Truncated ledger with a matching generation: not verified.
- No `init` in compose: open (`docker-compose.yml` has none).
- About 1,934 `older_key` rows stay until the owner runs the prune report and `--apply`: not verified (private data).
- A throttled `jobspy` source can count as proven; `jobspy_adapter` can report a blocked LinkedIn search as a read of 0 ads: not verified.
- Ledger growth, about 550 MB a year: open (the description is still stored in each ledger entry, `job_history.py`).
- Source order and per-source timeout policy: not verified.

**Tracker, jobs list, import**

- Closed panel: open (`stageRegistry.js` names it, no component renders it).
- Removal of the legacy `applicationTracking` field (tracker S4): open (still read in `ApplicationHome.jsx`, `JobTable.jsx`).
- Follow-up nudges and the reminders switch UI: open (enums and controller only, no component).
- CSV import of past applications: open (only a "CSV" origin label exists).
- Several contacts per application: not verified.
- Delete in the list row actions (Details only today): not verified.
- Wave 7: real-file check with one resume PDF and one LinkedIn PDF; the Continue / Save wizard fix: not verified.
- "Keep this ad" and document generation for a kept ad outside the scored list: not verified end to end (`NOT_IN_SCORED_LIST` still exists; the kept-ads sync now registers kept ads).
- Text search covers only rows with text in the browser; no bulk restore of kept-ad text; hand-entered jobs have no flag saying whether the server has them: not verified.
- The 5 MiB `localStorage` limit is an assumption: open (`STORAGE_QUOTA_CHARS = 5 * 1024 * 1024`).
- The demo loader writes `localStorage` directly: open (`loadDemoData.js`).

**Settings and security**

- Move the OpenAI key to the secret store and remove it from `.env`: not verified (`.env` is private).
- Settings > Usage & cost: not verified (a section "AI budget, provider and usage" exists; what is missing is not recorded).
- Sources consent as a modal: open (the inline checkbox is still in `JobBoardsPanel.jsx`).
- One real backup through `scripts/backup-check.js` (Wave 0): not verified.
- Fill from ad, AI step: not verified (the default allowlist lacks `job-import`; the owner's setting is private).
- `chmod 600` of the top-level files in `data/`: not verified.

**Tests and tooling**

- Flaky run-lock test in `tests/js/rescrape.test.js`: open (the test is still there).
- Bulk tailoring run that aborts outside the draft: open (only the malformed-draft case is tested, `test_llm_tailor.py`).
- `claude_code._call` with empty stdout and a non-zero exit: open (no such test found).
- `provenance_auditor.py` company match `cl in k or k in cl`: open (`python/quality_audit/provenance_auditor.py`).
- Test isolation by per-test data directory: open (the guards detect a change, they do not prevent it).
- Graphify build exits non-zero (Wave 4): not verified. Run the zero-token cycle on the real repo and file the upstream issue: not verified.

**Verified done, removed from the open list:** `scoringBehind` after a cancel (`scoringIsBehind` in `scripts/run-rescrape.js`); `lastImport.meta` after a partial import (`lastPartial`, `import_meta.py`); backup includes `analytics` (`DATA_DIRS` in `scripts/backup-handler.js`); tests for `run-tailor.js` and `/api/tailor/*` (`tests/js/tailorRoutes.test.js`).

## Phase 1 acceptance criteria - PROPOSED, owner to confirm

Measured on the ten postings in `tests/fixtures/postings/`; they implement the "Stable results", "Private by default" and "Every score is explainable" measures in [GOALS.md](GOALS.md). Status: criteria 3 and 4 hold at the close-out check (2026-11) and 2 is covered by tests on synthetic jobs; 1 has not been measured on the current code (needs live model calls). No owner confirmation is recorded (not verified).

| # | Criterion | Measured by |
|---|---|---|
| 1 | **Stability.** 3 runs per fixture with the same profile: requirement-id overlap >= 90%, status flips <= 5%, Fit spread <= 5 points | A script reports the three numbers per fixture and overall |
| 2 | **Shadow mode changes nothing.** Ranking, label and priority are identical with and without Fit stored | A test scores a fixture set both ways |
| 3 | **No personal identifiers leave.** No name, phone, e-mail or personal link in any payload sent to a provider | A test builds every payload from a profile with such strings |
| 4 | **Checks pass.** Lint, Vitest, pytest and the build | Commands in [CLAUDE.md](../CLAUDE.md) (Test commands) |

## Later, deferred and ideas

- **Deferred (owner):** UI redesign epic and design system, planning only, nothing built ([design-system/](design-system/README.md)); Company information standardization (planned, nothing built; the canonical job carries only a `company` string); shared job database for several users (goal only, [redesign/SHARED_JOB_DB_PLAN.md](redesign/SHARED_JOB_DB_PLAN.md); principle 15, single user, stands). Notes only (P1/P2): family subscriptions, new-ad notifications, canonical company dedupe, source coverage analytics.
- **Dev tool:** the Graphify adapter (`tools/graphify_adapter/`, slices S0-S6) is built; it is not part of the app.
- **Idea, parked:** HolyJobs browser extension for LinkedIn job and profile import (no tasks, no plan; notes in [DECISIONS.md](DECISIONS.md#idea-browser-extension-parked-notes-2026-11-09)).
- **Later:** multi-device access with server-side storage as master; scheduled discovery; more role families and prompt variants; Job Details tabs and AI spend per job; Step 6, a confirm dialog for the browser AI features ([redesign/BROWSER_STORAGE_POLICY.md](redesign/BROWSER_STORAGE_POLICY.md)); the "Urgent only" filter and Greenhouse per-job pay and deadline.
- **Ideas, not scheduled:** prompt templates for application answers (any run is an AI call: gate, redaction and confirm apply).
- **Inherited features:** discovery (LinkedIn via JobSpy, Infostud, Workable, Greenhouse, Lever, Ashby), job history ledger, enrichment facts, work-authorization rules, CV library and analysis, tailoring, outreach contact scraping. See [CHANGELOG.md](../CHANGELOG.md).
