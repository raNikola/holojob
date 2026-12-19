# Technical debt: inventory, ranking and refactor proposal

Status: read-only assessment, 2026-12-15, branch `list-cleanup` at `c5ca3b2`; item statuses for TD-01, 02, 04, 05, 06, 08 updated the same day (see each item). Nothing was refactored, run, measured on the host or sent anywhere. The owner decides what is done and in which order.

**Basis.** No earlier written assessment survives: `docs/ROADMAP.md` says the 2026-12-11 package "was delivered to the owner as a report, not committed", and no copy exists in the job temp directories or `~/holojob-eval`. The only written trace is the "Tech debt leftovers" list of 2026-11-02 (commit `215a2cd`, since removed from ROADMAP). This document starts from that list, re-checks each line against the code (section 4), and adds what the code shows today. Sizes come from `git ls-files` line counts; structure from `graphify-out/holojob/architecture.json` (stale: 31 files changed, 10 missing, 23 new since its build, so it was used for fan-in only; `graphify update .` is due); duplication from a read-only 8-line-window hash scan of `src`, `scripts`, `python`; data sizes from `ls -l` on `data/jobs` (names and sizes only, no content). Docs read by heading, not whole.

**Sizes.** S = under a day, one area. M = a few days, several files, needs a safety net first. L = a package of its own with a plan. **Benchmark** = a file in `~/holojob-eval/benchmarks/` that structures the same thing better; every such pointer is a deviation from Holojob's current design and is flagged as one. Where no benchmark helps, it says so.

## 1. Ranked table

Rank = risk to the owner's data or decisions, times what fixing it buys. Sizes are the cost of the fix.

| # | ID | Item | Category | Risk | Size |
|---|---|---|---|---|---|
| 1 | TD-01 | Job data lives in three whole-file JSON stores that grew 7x to 55x past the plan's sizes (`scored_jobs.json` 284 MB, `job_history.json` 172 MB) | Storage | High | L |
| 2 | TD-02 | The browser is still a second master for the owner's worked ads (whole-list `saveJobs`, `applied_manually` beside the application store, `applicationTracking`) | Storage | High | L |
| 3 | TD-03 | `scripts/api-handler.js`: one 930-line `if` chain, about 58 routes with business logic inline (**split 2026-12-15**, see TD-03) | Structure | Medium | M |
| 4 | TD-04 | About 33 data shapes, no validator, no migration layer; version fields on few files | Storage | Medium | M |
| 5 | TD-05 | Rules written twice, in the browser/Node modules and in Python, with parity tests for two of them only | Duplication | Medium | M |
| 6 | TD-06 | Flaky and order-dependent tests, and tests that detect but do not prevent a touch of real `data/` | Tests | Medium | M |
| 7 | TD-07 | The edges: about 27 Python modules open HTTP on their own, 496 `print(` calls, 21 `except: pass`; "what leaves DS9" has no single seam | Privacy / errors | Medium | M |
| 8 | TD-08 | Risky paths still untested (Claude CLI exit code, provenance company match, bulk-tailor abort, Infostud/Workable layout drift) | Tests | Medium | S |
| 9 | TD-09 | `data/` sprawl: 1.4 GB in `data/jobs` (14 loose `.bak-*` files), 959 MB in `data/backups`, strays at the top level, retention only for some backup kinds (see TD-09) | Storage | Medium | S |
| 10 | TD-10 | Oversized Python modules that carry the paid and privacy paths (`ai_gate.py` 1,377, `enrich_jobs.py` 1,245, `importer.py` 955, `run_rescrape.py` 923) | Structure | Medium | M |
| 11 | TD-11 | 17,000 lines of research code in the production tree (`python/calibration`, `scripts/measure*`, `pilot*`) and 1,161 lines of retired classification code still imported | Dead / legacy | Low | S |
| 12 | TD-12 | Runtime and dependency risk: Node 20 (end of life since 2026-04) in the Dockerfile and the test container; scraper libraries pinned in two virtualenvs | Dependencies | Medium | S |
| 13 | TD-13 | Hard-coded market: the `serbia` provider group name and Serbian place names in 55 files | Market | Low now | M |
| 14 | TD-14 | Python has no lint, type or dead-code check and no test coverage measurement on either side | Tooling | Low | S |
| 15 | TD-15 | Docs drift: `SHARED_JOB_DB_PLAN` sizes, ARCHITECTURE "Open problems" 2 and 4, STEP5 status line, a 3,741-line DECISIONS | Docs | Low | S |
| 16 | TD-16 | Naming leftovers: `fit3`/`fit21`/`jobops_fit`/`fit_assess`, `matchScore` vs fit vs Matching, `applied_manually`, `discovered`/`scored`/`history` | Naming | Low | S |
| 17 | TD-17 | Scoring passes cost 34 % of a full run (two whole-list passes) and the list index rebuilds from the 284 MB file | Performance | Medium | M |
| 18 | TD-18 | Jobs list on the database misses the performance criteria: History and ad-text search at 1x, History at 5x, the list route's peak memory (added 2026-12-19, ranked last by number, not by re-ranking) | Performance | Medium | M |

**Totals per category** (18 items): Storage 4 (TD-01, 02, 04, 09) · Structure 2 (03, 10) · Tests 2 (06, 08) · Duplication 1 (05) · Privacy and error handling 1 (07) · Dead or legacy code 1 (11) · Dependencies 1 (12) · Market 1 (13) · Tooling 1 (14) · Docs and naming 2 (15, 16) · Performance 2 (17, 18).
**Totals per size:** L 2 · M 9 · S 7.
**Per risk:** High 2 · Medium 11 · Low 5 (TD-11, 13, 14, 15, 16).

## 2. Details of the top 10

### TD-01: whole-file JSON job stores (L, High)

**Status 2026-12-19: done.** The SQLite migration is closed with release 3 live: all thirteen stores are database-only (`SQLITE_MIGRATION_PLAN.md` sections 38 and 39). What it did not meet is TD-18.

**Status 2026-12-15:** measured (`STORAGE_BASELINE.md`); owner direction: SQLite, PostgreSQL out of scope, JSON optimisation skipped. **Plan written: `SQLITE_MIGRATION_PLAN.md`** (schema, data-access layer, two-runtime concurrency, driver recommendation, staged migration with no backups, verification). **Stage 0 built 2026-12-15** (`SQLITE_MIGRATION_PLAN.md` section 14): `scripts/db/` and `python/storage/` (connect, pragmas, `BEGIN IMMEDIATE` transactions, migration runner, row revision, snapshots in Python), shared `db/migrations/0001_schema.sql` (`STRICT`; SQLite 3.40.1 in the Python image is above the 3.37 floor), mandatory isolation refusal in both runtimes, tests with temp databases; nothing is cut over, no store reads or writes SQLite, `data/db/` does not exist. Next: the importer, verifier and rollback (plan stage 1). **Owner decisions 2026-12-15 (folded into the plan):** driver is the built-in `node:sqlite` behind `scripts/db/driver.js`, `better-sqlite3` dropped; portable SQL stays as a rule, `STRICT` allowed; `connect()` refuses the real database path under test in both runtimes, with tests; `paid_journal` stays until a crash test proves the replacement; a Recalculate becomes visible all at once in one short transaction; rollback needs a verified reverse export first; snapshots by `VACUUM INTO` (last 1 before a schema change or cutover, last 3 before a Recalculate, an older valid one kept until the new one is verified, creation time measured on the full database; a plan item only). **Order of work:** Node upgrade (TD-12), API handler split (TD-03), SQLite foundations/schema/adapter, backup + importer + verifier + rollback, staged migration, SQL list queries, post-migration benchmark, legacy JSON cleanup. Open questions 4 and 5 of plan section 11 are resolved.

- **What and where.** `data/jobs/scored_jobs.json` 283,917,422 bytes, `job_history.json` 172,131,447, `discovered_jobs.json` 27,867,462 (4,055 rows on 2026-12-15; the earlier 15,755 was not the row count of this file). The Node list route (`scripts/job-list.js`: `JSON.parse(fs.readFileSync(file))`, line 211) holds the whole index in memory and rebuilds it whenever the revision (size and mtime of the files) changes, which every scoring write does. Python steps read and rewrite the same files whole (`run_scoring.py`, `job_history.py`, `importer.py`, `staging.py`).
- **Why it matters.** `SHARED_JOB_DB_PLAN.md` line 275 judged "JSON files rewritten wholesale by one writer" fine at 4 MB / 14.5 MB / 5.2 MB; the files are now 7x / 12x / 55x that. Costs already visible: memory peak in the Node server on each rebuild; a crash during a write of 284 MB (mitigated by atomic replace, not removed); `data/backups/auto/scored_jobs.json/` holds three pre-rescore copies of 241 to 284 MB; every list revision change re-parses everything. Open decision Q6 in the plan (SQLite or JSON) is unanswered.
- **First, in place.** (1) A measurement, run by the owner: peak RSS of the server after one index build, time of one build, wall time of one scoring write, on a scratch copy (the repo's `scripts/measure_scoring_pass.py` pattern: profile on a copy, prove identical output). (2) The existing parity tests (`jobListParity.test.js`, `test_view_guard.py`, `view-generation.json` fixture) stay green as the proof of "same rows".
- **Benchmark.** `job-ops/orchestrator/src/server/db/schema.ts`, `db/migrate.ts`, `repositories/jobs.ts` (one SQL schema with migrations and a repository per table); `applypack/prisma/schema.prisma`. **Deviation:** Holojob keeps JSON files with one writer today, and the storage engine is an open question (`SHARED_JOB_DB_PLAN.md` Q6). A database is a product-architecture change, so only the measurement is proposed now; the move is the owner's decision.

### TD-02: the browser as a second master (L, High)

**Status 2026-12-19: done** (release 3 live): the job list, job state, applications, per-ad data, profile, intelligence and AI Memory have one master, the server database. The notes below are the history.

**Status 2026-12-16 (later):** the profile and the intelligence have a server master too (SQLite `candidate_docs`, flag off, plan section 35); with that, nothing the owner types lives only in the browser except `job-dashboard-ai-memory` (AI-derived, open). Cleanup tag `profile-server-cleanup-ready` removes the browser-as-source paths of the profile.

**Status 2026-12-16:** the owner's per-ad data (notes, extra links, source, outreach, AI insights, tailored-files index) has a server master, built flag-gated and off (`SQLITE_MIGRATION_PLAN.md` section 32): per-ad compare-and-set routes, a verified import, the browser's whole-list save replaced by per-ad patches while the flag is on. Still open: status / Keep (job_state) and `applied_manually` / `applicationTracking` beside the application store, and the flag flip with the import (owner).

**Status 2026-12-15:** unchanged. How it interacts with a server-owned database, and the open sequencing question, are described in `SQLITE_MIGRATION_PLAN.md` section 9 (not decided).

- **What and where.** STEP5 server master is "not built" (`STEP5_SERVER_MASTER_PLAN.md` line 3). `saveJobs` is called from 8 files (22 references: `jobsStore.js`, `jobStorage.js`, `JobsHolder.jsx`, `SettingsHome.jsx`, `OutreachDashboard.jsx`, `ApplicationHome.jsx`, `jobTexts.js`); the whole list is saved from memory. `applied_manually` has 42 references in code beside the application store (`allAds.js:124`, `:216`). `applicationTracking` is read by about 25 `src/` modules and 17 tests (DECISIONS "Legacy cleanup": a stored format; removal "is its own migration, ROADMAP Phase 3"). 17 files use `localStorage`; the allowlist (`src/modules/browserStorage/allowlist.js`, 25 keys) is enforced by a test.
- **Why it matters.** Notes, status, Keep, outreach and tailored assets of worked ads live in one browser profile. Clearing site data, a second device or a private window loses or forks them; the server's per-ad precondition (2026-12-14, `baseEntry` on `/api/jobs/state`) fixed the lost-update race for status but not the single copy. Two truths for "applied" is the most likely source of a wrong Active count.
- **First, in place.** A characterization test of the three Applied rules (store non-voided, `applied_manually`, History) across `composeJobList` and the server list; `tests/js/rowActionsReal.dom.test.js` (real screen, real route) as the UI net.
- **Benchmark.** `job-ops/orchestrator/src/server/repositories/jobs.ts` (the server owns job notes and state); `jobsync/prisma/schema.prisma` and `prisma/migrations` (server-side per-job records). Deviation: both are database-backed; the Holojob plan is files plus an API.

### TD-03: `scripts/api-handler.js` (M, Medium)

**Status 2026-12-15: split, no behaviour change.** `api-handler.js` is now a 50-line dispatcher; the 60 inline route entries (73 method and path combinations) and the nine store handlers are one ordered table (`scripts/api/table.js`) over domain modules (`scripts/api/routes/*.js`), same order as the old chain; layout and rules in `docs/ARCHITECTURE.md` "`/api` route layout". The handler bodies moved verbatim (the only edits: `oneRun` / `cvMatch` became the `match` argument, two `import('./backup-handler.js')` paths, a declined match returns `false` instead of falling out of its `if`, `sendJson` is exported, the settings-handler `||` chain is a loop, and the comment "AI budget gate: ..." moved from the cover-letter-accept route to `GET /api/ai/usage`, which it describes). Safety nets, committed first and green on the old file: `tests/js/apiRouteInventory.test.js` (182 cases: each route's calls, status and position against the eight settings and nine store handlers, wrong method, guard, body caps) and, with the split, `tests/js/apiRouteTable.test.js` (the ordered list; the four routes that read real data are pinned there). The 18 existing test files that touch the handler are unchanged and pass. Found while moving, recorded and not changed: callerless routes (the eight below, and no literal `/api/discovery/status` in `src/`); no table route answers 405 (a wrong method is the generic 404) while the store handlers answer 405 with `Allow`; `/api/jobs/employer/<unknown>` answers its own `{ok:false,error:'not_found'}`; for the nine feature routes `body.feature` overrides the feature the path names; eight routes read `<ROOT>/data` directly and so ignore `HOLOJOB_DATA_DIR`; `/api/claude/login` and `/api/interviews/...` have no try/catch (a damaged JSON file throws out of the handler); error shapes differ (`{error}`, `{ok:false,error}`, `{ok:false,error,message}`) and a thrown error is 400 on some routes and 500 on others (`/api/ai/cv-analyze/preview` 400, `/api/ai/cv-analyze` 500; the manual, kept and employer routes 400).

- **What and where.** 1,157 lines; `handleApiRequest` runs from line 232 to the end, one chain of `if (url === ... && req.method === ...)` for 58 routes, mixed with inline logic: backup export (lines ~876-923), `cv-analyze` (~654-708), `ai/chat` (~1013-1051), `cvs` upload (~708-745). Nine sibling handlers (`sources-handler.js`, `mutes-handler.js`, `schedules-handler.js`, ...; 2,051 lines in all) already show the split pattern; 18 test files touch `api-handler`.
- **Why it matters.** Every route change risks the neighbours; guard order (`guardApiRequest`) and 413/400 behaviour is repeated by hand. Eight routes have no `src/` caller (DECISIONS "Legacy cleanup": `/api/claude/*`, `/api/scoring/status`, `/api/tailor/status`, `/api/projects/status`, `/api/interviews/`, `/api/outreach/contacts`, `/api/outreach/generate`): dead surface that still has to be guarded.
- **First, in place.** A route table test: every (method, path) the handler answers, its status for a malformed body and for a request that fails the guard, captured before any move. Then move groups into handlers one at a time with that test green.
- **Benchmark.** `job-ops/orchestrator/src/server/api/routes.ts` plus `api/routes/*.ts` (one file per area) and `api/routes/api-contract.test.ts` (the route table pinned by a test). Same direction as Holojob's own handlers; no deviation beyond adopting a table.

### TD-04: no schema or migration layer (M, Medium)

**Status 2026-12-15:** designed inside the SQLite plan (`SQLITE_MIGRATION_PLAN.md` section 8: numbered SQL migrations shared by Node and Python, `row_version` for JSON blobs, hand-written validators at the repository boundary, the importer's dry run as the drift checker). Not built.

- **What and where.** `docs/redesign/data-shapes.md` documents 33 shapes (1,812 lines); in code there is no validator (no `jsonschema`, `pydantic`, `zod`; only `python/calibration/bench_fit/adapters.py` mentions one). Version fields exist on few files (`run_log.py` `"version": 1`; `job-state.json` v1). Readers tolerate missing fields case by case.
- **Why it matters.** A malformed or half-migrated file surfaces as a wrong list or a crash far from the cause (the `view-guard` and "unreadable file" paths exist because of it). It is also the precondition for TD-01 and TD-02: a migration needs a declared shape.
- **First, in place.** A read-only checker run by the owner on a scratch copy that reports, per shape, count of rows missing a required field (counts only, via `scripts/inspect-private-data.py` style). That measures the real drift before any validator is added.
- **Benchmark.** `career-ops/validate-profile.mjs`, `doctor.mjs`, `validate-portals.mjs` (validators run by hand and in the doctor); `job-ops/orchestrator/src/server/db/migrate.ts` and `db/migrations` (versioned migrations with a test `migrate.test.ts`). Deviation: adds a validation dependency or a hand-written checker.

### TD-05: rules written twice (M, Medium)

**Status 2026-12-15: parity fixtures built** (`tests/fixtures/parity/*.json`, read by `tests/js/parity.test.js` and `tests/python/test_parity_fixtures.py`; findings, two fixes and two recorded differences in `docs/redesign/PARITY.md`). Not covered because there is no second implementation: blocking and the percentage (Python only), language detection (Python only), the text-date reader (Python only), salary parsing (Python only).

- **What and where.** The browser modules also run on the Node server (`job-list.js` imports `src/modules/jobs/*`), and the pipeline runs the same rules in Python. Pairs found by file name: `qualification` (3 JS, 1 py), `jobDeadline.js` / `deadline.py`, `languages.js` / `profile_languages.py` / `gates.py`, `workAuthorization.js` / `gates.py` / `location_text.py`, `jobSalary.js` / provider pay, `recommendedWindow.js` / `window`. Parity tests exist for two: `jobListParity.test.js` and `test_window_parity.py` (with `tests/fixtures/recommended-window.json` as the shared fixture, the good pattern).
- **Why it matters.** The standing rule is "the code scores and applies caps". If the list's reading of an eligibility or deadline differs from the scorer's, the owner sees an ad as open that the pipeline blocked, or the reverse. The whole-word language matcher fix (`18a5131`) had to touch "the engine gates and the blocking readers that share it", which shows the cost.
- **First, in place.** One shared fixture per pair (input rows to expected decision), read by both a Vitest and a pytest file, as `recommended-window.json` does. Start with qualification, deadline and language.
- **Benchmark.** `job-ops/shared/src` (one shared package imported by server and client). Deviation: Holojob mixes JS and Python, so a shared package is impossible; shared fixtures are the compatible form.

### TD-06: flaky tests and isolation (M, Medium)

**Status 2026-12-15: fixed** (`docs/DECISIONS.md` "Safety nets"). The four flakes were root-caused, not retried: the JS run-lock test (a background reconcile read the next test's data folder), the two Python tests (`monkeypatch.undo()` also undid the isolation, so a test took the real run lock), `rowActionsReal` (a fixed pause as "loaded", and a click lost to the first list answer). `rowActionsReal` did flake, under load, which the text below could not confirm. Isolation now prevents instead of detecting: per-test data folder, injected path, a guard in JS and Python that fails hard on the real `data/` (`ARCHITECTURE.md` "Tests and pre-push hook"). Stability evidence is in DECISIONS.

- **What and where.** Known: `tests/js/rescrape.test.js` run-lock (ROADMAP line 186, open); `test_cancel.py::test_a_cancelled_run_whose_dropped_ads_could_not_be_saved_...` and `test_view_guard.py::test_recovery_import_of_a_staged_run_...` (DECISIONS line 1454, cause not pinned, "known flaky tech debt"); `tests/js/rowActionsReal.dom.test.js` was named in the brief as intermittent, but no document records a flake for it (DECISIONS line 3564 only describes it), so it stays unverified here. Size: 3,295 Python test functions in 241 files, 2,719 JS in 264; 33 test files use sleeps, timers or `waitFor`. Isolation: the real-data guards detect a change after the fact; ROADMAP line 190 "per-test data directory: open".
- **Why it matters.** A flaky test teaches the owner to ignore a red gate, and the pre-push hook is the only gate. Detect-not-prevent means one bad test can still write real `data/` (the 2026-11-09 incident).
- **First, in place.** A measurement run by the owner: each suspect file 30 times in isolation and 30 times in the full run (`-n 0` and default), counting failures. That turns the list into numbers before any fix.
- **Benchmark.** `career-ops/test-all.mjs` and `upgrade-tests.mjs` (a runner that names its suites); none covers flake handling. No benchmark structures this better.

### TD-07: the edges, egress and logging (M, Medium)

- **What and where.** Outbound HTTP is opened directly in about 27 Python modules (providers, `ats_boards.py`, `board_harvest.py`, `watchlist.py`, `expiry_check.py`, `repost_counter.py`, `manual_jobs.py`, `llm_client.py`, `ai_gate.py`, `scrape_linkedin_contacts.py`, ...) and in `scripts/run-outreach.js` and `scripts/update-check.js` (package names to pypi and npm). `python/job_import/safe_fetch.py` is a guarded fetch used by import only. Logging: 496 `print(` in `python/`, 33 `logging` uses, 71 `console.*` outside the run scripts; 21 `except ...: pass` blocks.
- **Why it matters.** The privacy rule is "nothing leaves except through the gate and redaction". For the AI path that holds (`ai_gate.py`). For the search path the queries (target roles, locations) leave by design, but there is no single place that shows every host and payload class, so a new provider can add an egress nobody reviews. Silent `except: pass` hides failures the owner cannot read in logs (standing rule: protected ads must show on Activity, not only in a log line).
- **First, in place.** A read-only inventory: grep-based list of every outbound call site and the fields it can send, checked against `.claude/rules/privacy-inventory.md` (counts and host names only). Then a test that fails when a new module opens HTTP without being on that list (the pattern of the `allowlist.js` test).
- **Benchmark.** None read for this; `job-ops/orchestrator/src/server/infra` was seen to exist but not opened. Flag: no benchmark claim made.

### TD-08: untested risky paths (S, Medium)

**Status 2026-12-15: three of four closed, with tests.** `claude_code._call` now fails on a non-zero exit with no answer (a real bug: it was read as an empty successful answer); a failure outside the draft in one job of a bulk tailoring run no longer discards the other jobs (real bug, `run_tailor.main`); the provenance company match is whole-word (real bug: "Zed" made "Zeditor" known; it can raise more `needs_review` statuses, no rule changed). Infostud/Workable layout drift stays open.

Still open from the 2026-11-02 list, confirmed on today's code: `python/llm/claude_code.py::_call` never reads the exit code (no `returncode` in the file); `provenance_auditor.py:101` still matches companies with `cl in k or k in cl`; a failure outside the draft in a bulk tailoring run stops `run_tailor.main()`; `ARCHITECTURE.md` problem 4 (Infostud/Workable parsing breaks silently), now partly covered (`test_infostud_*.py`, `tests/fixtures/postings/*.json`; Workable client has none by name). Each is a small test for a rule that would hurt (standing rule 4), so no pinned snapshots. Benchmark: none.

### TD-09: `data/` sprawl (S, Medium)

`data/jobs` 1.4 GB (35 entries, 14 `.bak-*` / `pre-*` copies, e.g. `scored_jobs.json.pre-deploy-20261201` 93 MB, `job_history.json.bak-pre-w5read-20261118` 41 MB); `data/backups` 959 MB (three pre-rescore copies of `scored_jobs.json` kept by design, 2026-11-23); `data/cache` 422 MB; top-level strays (`competency-*.md/json`, `profile.bak-20261104-160550`, `engine-snapshot.json`, `discovery-test.log`, `requirement-remap.json`, `data/chat/` upstream leftover). **Retention (checked 2026-12-15 against `docs/ARCHITECTURE.md` "Automatic backups" and the code; the earlier "no retention rule" was wrong as a blanket statement).** Pruned by code: `data/backups/auto/<file>/` keeps the last 10 versions per file and, for `scored_jobs.json`, the last 3 `-pre-rescore` copies (`python/job_scoring/auto_backup.py` `KEEP_DEFAULT`, `KEEP_BY_FILE`; Node twin `scripts/auto-backup.js`); `data/backups/profile-import-*` keeps 10 (`scripts/profile-backup.js` `IMPORT_BACKUP_KEEP`); the cache stores `jobops-fit.json`, `fit3.json` and the fit-assessment store keep 3 `.bak-*` copies (`KEEP_BACKUPS = 3` in `jobops_fit.py`, `classify_new.py`, `fit_assess.py`); `data/jobs/staging/` keeps the last 3 runs (`scripts/backup-handler.js`). **No pruning in code:** `data/backups/job_history.json.pre-extract-ledger-ads[-n]` and `.pre-restore-dropped-rows[-n]` (numbered, never overwritten: `extract_ledger_ads.py:68-72`, `restore_dropped_rows.py:87-91`; 41 to 46 MB each), `data/backups/applications-<stamp>/` (`scripts/export-applications-snapshot.js`), `data/backups/browser-state-<stamp>.json` (`scripts/job-state-store.js:208-213`), `competency-2c3-*` (`competency_backup.py`), `infostud-description-*` (`infostud_repair.py`), `data/profile.bak-<time>` (`scripts/profile-reset.js`); and the loose `data/jobs/*.bak-*`, `*.pre-deploy-*` and `data/backups/profile-restore-*` copies, which no code in the repo creates (made by hand at releases and restores), so no rule can prune them. Each copy outside the pruned kinds is another private file with the owner's data. Code does not touch `data/`; the owner decides what to delete. First, in place: a report-only script that lists files by age and size and says which code writes or reads each (so nothing live is removed). Benchmark: `jobsync/backup-db.sh` (one backup script with a defined target); `career-ops` keeps user data apart from the system layer (`validate-system-paths-coverage.mjs`). Deviation: none.

### TD-10: oversized Python modules (M, Medium)

**Status 2026-12-19 (later): the `ai_gate.py` split below is deployed.** The other oversized modules are unchanged.

`python/llm/ai_gate.py` 1,377 (budget, ledger, redaction, selection and call rows in one file), `job_scoring/enrich_jobs.py` 1,245, `job_discovery/importer.py` 955, `run_rescrape.py` 923, `job_scoring/jobops_fit.py` 872, `blocking.py` 818, `staging.py` 792; JS side `application-store.js` 1,616 (well covered: 1,828 lines of tests). The risk is concentrated in `ai_gate.py`: it is the budget and privacy chokepoint, so every change to it needs the whole file in mind. The block-duplication scan found little copy-paste (the biggest overlaps are `ashby_provider.py`/`lever_provider.py`, `fit_assess.py`/`jobops_fit.py`, and `mutes`/`watchlist`/`sources` handlers and stores, 3 to 7 windows each), so the debt here is size and mixing, not duplication. First, in place: for `ai_gate.py`, the existing gate tests plus a call-site list of its public functions; split only along already separate responsibilities. Benchmark: `job-ops/orchestrator/src/server/repositories/*.ts` and `services/` (small files per concern). Deviation: none.

**Status 2026-12-19** (branch `refactor/td10-ai-gate`, not deployed): `ai_gate.py` split (1,412 lines into `ai_gate.py` 738 plus `gate_base`, `gate_ledger`, `gate_pricing`, `gate_settings`, `gate_cli`), no behaviour change, proven by `tests/python/test_ai_gate_characterization.py` recorded before the split. The other modules named above are unchanged.

## 3. Items 11 to 18 (short)

| ID | What and where | Why | Size | In place first | Benchmark |
|---|---|---|---|---|---|
| TD-11 | `python/calibration` 6,732 lines in 42 files; 58 `scripts/measure*`, `pilot*`, `probe*`, `dryrun*` files, 10,031 lines (e.g. `measure_fit_p3.py` 787, `measure_embedding_signal.py` 485); classification code retired 2026-12-10 but imported by `fit_assess.py`: `classify_new.py`, `role_class.py`, `fit3.py`, `fit21.py` (1,161 lines). About 14 % of all code. | Noise for every reader and for the graph; frozen files (`fit_p3.py`, `stage_a.py`) cannot be changed without breaking the evidence they reproduce. | S | Decide per file "frozen evidence" or "delete"; the owner's frozen-calibration rule decides | `job-ops/knip.json` (dead-code tool configured with entry points) |
| TD-12 | `Dockerfile` line 2 and the CLAUDE.md test commands use `node:20-bookworm` (Node 20 reached end of life in April 2026); `python-jobspy` 1.4.0 (LinkedIn scraping), `jobdrop` 2.10.0 in its own `.venv-jobdrop` because it needs `curl-cffi<0.8`; `numpy` 1.26.3 vs 2.5.5 across the two environments; `tsx` runs the production server. | A scraper library breaks on a site change with no notice; an unsupported runtime gets no security fixes. | S | Owner-run: pull the image, run the three test commands and the smoke script, build on a scratch tag, run the fast tier (see Status) | none read |

**Status 2026-12-15:** owner decision: leave Node 20 for a line that ships `node:sqlite`; try **26** first, **24** if anything fails on 26. **File changes committed** on `list-cleanup` (pins moved to the 26 line in `Dockerfile` (both stages), `CLAUDE.md` and the docs' test commands, `scripts/test-tier.sh`, `scripts/node-sandbox`, `scripts/run_packages.py`; `package.json` engines `>=24`; `scripts/smoke-node-sqlite.js`). **Update 2026-12-15 (later): verified on Node 26.15.0, stays on 26** (lint, 3511 Vitest passed / 23 skipped, build, smoke; two test-side fixes for Node 25+ Web Storage and fetch, see `DECISIONS.md` "Node 26 verified"). The next sentences are the state before that run. **Not yet verified on 26 or 24:** only `node:20-bookworm` and `node:22-slim` were on the host and nothing may be pulled by Code; on 22.23.5 lint is clean and Vitest passes (3490 passed; the 8 failures are `gitHooks.test.js`, caused by the slim image having no `git`), and the smoke script passes. Finding: `pdfjs-dist` 6.0.227 already declares `node >=22.13.0 || >=24`, so the current Node 20 production image was already outside its range. If 26 fails, switch every pin to 24 (the Status in the Node commit report lists the one-line command) and record what failed here.

**Status 2026-12-18** (branch `chore/dependency-update`, not deployed): all pins at their latest versions, so the numbers in the row above are historical: `python-jobspy` 1.5.0, `numpy` 2.5.5 in both environments, `tsx` 4.23.16. `jobdrop` keeps its own virtualenv and pins (`curl-cffi<0.8`). Details: `docs/DECISIONS.md` "Dependency update and clean-up".
| TD-13 | `serbia` is the default provider group (`source_definitions.py:72,75`, `provider_registry.py:47`, `run-discovery.js` 3 places, `package.json` `discover:jobs`); 55 files mention it; Serbian place names in `location_text.py`, `geography.py`, `gates.py`, `searchCountry.js`. The group already holds global boards, so the name is a label, and the profile has relocation on. | Low risk for one user in Niš; it blocks any change of market and misleads readers. | M | A test that the group list is the same after a rename with an alias | `career-ops` portals file (`validate-portals.mjs`: companies and portals as data) |
| TD-14 | No `ruff`, `mypy`, `pyproject.toml`, or coverage setting anywhere (`vitest.config.js` and `pytest.ini` have none); JS has `eslint.config.js`. | Unused imports, dead functions and untested branches are found by reading. | S | Owner installs; run report-only, no gate | `job-ops/biome.json`, `knip.json` |
| TD-15 | See section 4: stale plan sizes, ARCHITECTURE problems 1 to 5, STEP5 "PLAN" header; `DECISIONS.md` 3,741 lines (a long append-only log), `data-shapes.md` 1,812, `TRACKER_PLAN.md` 1,498; graphify graph stale. Mechanical check: every `src/`, `scripts/`, `python/`, `tests/` path cited in ARCHITECTURE, ROADMAP, CLAUDE.md and the rules exists. | Readers (and the model) pay tokens on every read; the claims can be older than the code. | S | none | `career-ops/ARCHITECTURE.md` (one short map; Holojob's `holojob-architecture` skill plays that role) |
| TD-16 | `fit3`, `fit21`, `jobops_fit`, `fit_assess`, `classify_new` (history of fit variants); `matchScore` vs fit vs Matching percentage; `applied_manually`; `discovered_jobs.json` vs `scored_jobs.json` vs `job_history.json` (names say little); `data/chat/` upstream leftover. | Wrong guesses by readers; part of TD-02. | S | `docs/GLOSSARY.md` entries first, renames later | none | **Status 2026-12-16:** GLOSSARY entries written (fit variants, the three job files, `applied_manually`); no rename done (renames touch stored keys and file names, owner-run migrations; left for the owner's go).
| TD-17 | Perf report 2026-12-14 (`~/holojob-eval/perf-report-1.md`): scoring-prepare and final scoring are 64.7 of 192 min (34 %) with nothing sent; 2026-12-09 profile cut the per-row cost with identical rows (DECISIONS "Scoring pass speed"); the files have grown since (15,755 rows). | A full run is 3 hours, mostly LinkedIn waits (63 to 89 min) and these two passes. | M | `scripts/measure_scoring_pass.py profile` baseline, and the identical-rows proof used on 2026-12-09 | `job-ops/orchestrator/src/server/pipeline` (stages as separate files) |

**TD-12 status 2026-12-19: done.** Node 26 is what release 3 runs.

**TD-17 status 2026-12-19 (later): deployed and measured.** Real data, 25,351 jobs: 347.2 s before, 256.5 s after (about 26 % faster); digests equal, differing rows 0, bytes equal (328,482,530), module origin verified.

**TD-17 status 2026-12-19** (branch `perf/td17-scoring`, not deployed): the two passes it names were sped up on 2026-12-09 and 2026-12-14; a third, output-identical round now (`docs/plans/td17-scoring-speed-2026-12-19.md`), about 2x on synthetic ads. Real speed and identity: the owner's measurement run.

### TD-18: Jobs list performance on the database (M, Medium)

Open, recorded 2026-12-19 after release 3 (stage 7) went live. Nothing was optimised or re-measured for this entry: the figures are the 2026-12-18 runs (`storage-baseline-raw/*-2026-12-18-stage7.json`; comparison and its limits: `SQLITE_MIGRATION_PLAN.md` section 39). Related: TD-17 (scoring passes) is a different cost.

**Acceptance criteria. Fixed: they are not changed or tuned.**

| Criterion | Today |
|---|---|
| Warm Jobs request at 1x: at most 300 ms for every query | fails: `active_search_term` 465 ms, `history_first_page` 1,041 ms |
| Slowest warm request at 5x: under 1 s | fails: `history_first_page` 4,604 ms |
| Node peak RSS of the list route at 1x: at most 1 GB | fails: 1,183 MB |
| Single-row update: at most 50 ms | passes, must keep passing |
| Data integrity clean (`verify_sqlite`) | passes, must keep passing |

The known deviation, the first request right after a scoring write, is reported, not a failure.

Measured with `scripts/measure-storage-baseline.js`, judged with `scripts/compare_storage_baseline.py` (owner runs the measurement). In place first: the list parity tests (`jobListParity.test.js`). Benchmark: none read for this entry.

**Status 2026-12-19** (branch `perf/jobs-list-td18`, not deployed): optimised, plan and synthetic figures in `docs/plans/td18-jobs-list-2026-12-19.md`. The criteria are **not yet met on record**: that takes the owner's run on the real data.

**Status 2026-12-19 (later): deployed; the owner's first measurement on the real data.** The real data has **25,351 jobs** (the 22,096 in the 2026-12-18 result files is the row count of the old JSON file, not of the database). `active_search_term` 310 ms and `history_first_page` 317 ms against the fixed 300 ms; the other 1x queries pass; Node peak RSS 923 MB (criterion met). The 5x run crashed with only `Node.js v26.15.1` kept: see `docs/plans/measure-harness.md`. The criteria stand unchanged.

## 4. Status of the 2026-11-02 "Tech debt leftovers" list

| Line then | Today |
|---|---|
| "Mark as applied" sets old status beside the application store | Open, now TD-02 (42 references) |
| Whole-list save from Jobs, Applications, Outreach | Open, TD-02; the lost-update race for status fixed 2026-12-14 (per-ad `baseEntry`) |
| Hard-coded `serbia` group | Open, TD-13 (55 files) |
| `test_llm_tailor.py` strict xfails (fact gate, hidden reasons, redaction, no confirm) | The file has no strict xfail now (only a docstring mention); three remain in `test_import_layouts.py` and one in `test_filtered_ads.py` by design |
| `run-tailor.js` and `/api/tailor/*` untested | Fixed: `tests/js/tailorRoutes.test.js` exists |
| Empty stdout with non-zero exit from the Claude CLI | Fixed 2026-12-15 (test in `test_llm_tailor.py`), TD-08 |
| "dynamic" not in `BANNED_PHRASES` | Not re-checked |
| `provenance_auditor` company match | Fixed 2026-12-15 (whole-word match, test in `test_provenance_auditor.py`), TD-08 |
| Bulk tailoring run that aborts | Fixed 2026-12-15 (`run_tailor.main` keeps the other jobs; test in `test_llm_tailor.py`), TD-08 |
| `chmod 600` of top-level `data/` files; "Fetching is paused" log noise | Owner steps, not verifiable here |

**Fixed since, from the brief:** legacy cleanup 2026-12-14 (four dead routes and their wrappers, unread constants; DECISIONS "Legacy cleanup"); scheduler built 2026-12-15 (replaces ARCHITECTURE open problem 9 "nightly run"); Applications finish and corrections (event-sourced store, `atApply`, derived next action, `tailorRoutes` test); Eligibility B2B wording 2026-12-15; classification retired 2026-12-10 (code left, TD-11); scoring pass speed 2026-12-09; atomic writes and per-ad preconditions 2026-12-14; secrets and AI key moved off `localStorage` (BROWSER_STORAGE_POLICY findings 1 and 2 are now legacy read-and-remove code only, `aiSettings.js:82-103`, `linkedinCookie.js`).

**Docs drift found:** `SHARED_JOB_DB_PLAN.md` line 275 sizes (4 / 14.5 / 5.2 MB vs 28 / 172 / 284 MB); `ARCHITECTURE.md` "Open problems" 1 (flat dimensions, from the 2026-10-24 run, before the Matching percentage replaced them) and 2, 4, 5 are dated October observations with no date; problem 9 is built; `STEP5_SERVER_MASTER_PLAN.md` line 3 stops at 2026-11-09; `PHASE0_AUDIT.md` is marked a snapshot at `b02347b` (correct, left alone). `BROWSER_STORAGE_POLICY.md` section 0 still lists findings that are fixed. The `ROADMAP.md` "Package order" line (57) still says the assessment is "delivered to the owner as a report, not committed"; this file is the committed version.

## 5. Recommended order

1. **Safety nets first (S, no behaviour change): TD-08, TD-06 measurement, TD-14 report.** They cost days, they make every later package safer, and TD-06's numbers say which tests may be trusted as a net.
2. **TD-03 api-handler split** (first refactor package below): contained, high test cover, no data change. Owner order 2026-12-15: the Node upgrade (TD-12) comes first, then this, then the SQLite foundations.
3. **TD-05 shared fixtures** for qualification, deadline, language (second package): protects the eligibility work that comes next in the owner's order.
4. **TD-01 measurement, then the owner's decision on Q6.** The storage move is the largest risk and the largest decision; do not start it before the numbers.
5. **TD-04 checker, TD-02 migration** after TD-01's decision (both depend on a declared shape).
6. **TD-07 egress inventory** (third package) can run in parallel with step 2 to 3, read-only first.
7. TD-09, TD-11, TD-12, TD-13, TD-15, TD-16 as small separate commits whenever the owner wants; TD-09 and TD-11 need the owner's per-file decision.

Product decisions this order does not need: none. Decisions it leaves to the owner: Q6 (files or SQLite, TD-01), which frozen calibration files may be deleted (TD-11), retention for backups (TD-09), Node version (TD-12).

### First three refactor packages (A done 2026-12-15, B and C not started)

**Package A: split `scripts/api-handler.js` into route modules (TD-03, M). Done 2026-12-15** (dispatcher 50 lines; see TD-03).
- **Scope.** Move route groups out of `handleApiRequest` into handler files that follow the existing nine (`sources-handler.js` style): jobs and manual jobs, tailor, ai, profile/cv, backup, outreach, quality, pipeline/health. Keep `guardApiRequest` first, one dispatcher, same paths and statuses. No route added or removed (the eight callerless routes are a separate owner decision).
- **Safety net before touching.** A route-table test: for every (method, path) in the current chain, the status and the JSON `ok`/error shape for a well-formed request against a temp data directory, a malformed JSON body, a wrong method, and a request the guard refuses. The 18 existing test files that touch the handler must pass unchanged.
- **Shows nothing broke.** The route-table test and the 18 files green before and after with no edit to a test; `git diff --stat` shows only moves; a line count of the dispatcher under 150; the Vitest realDataGuard and the fingerprint check clean.

**Package B: shared parity fixtures for eligibility rules (TD-05, M).**
- **Scope.** For qualification (blocking), deadline and language: one JSON fixture of inputs and expected decisions under `tests/fixtures/`, read by both a Vitest and a pytest. Fixes only the divergences the fixtures expose, each listed as a finding for the owner before it changes a decision (a change in who is blocked is a product rule).
- **Safety net.** The fixtures are the net; first run them against current code, report mismatches, change nothing until the owner rules on each.
- **Shows nothing broke.** Both suites green on the fixture; the walk list, Recommended window (206 ids at the last measurement) and the Active ids identical before and after, using the read-only comparison the Legacy cleanup used (`scripts/measure-applied-effect.js` style).

**Package C: outbound-call and logging inventory with a guard test (TD-07, M, read-only first).**
- **Scope.** Step 1: the inventory (call sites, hosts, payload classes) written next to `privacy-inventory.md`. Step 2: a test that fails when a module outside the list opens HTTP. Step 3, only if the owner agrees: replace the 21 silent `except: pass` with a logged and, for protected ads, Activity-visible reason (a new reason code in `protected_audit.py`, `run-history.js`, `runView.js`, by the standing rule).
- **Safety net.** `test_protected_audit`-style tests for the reason codes; the existing gate and redaction tests unchanged.
- **Shows nothing broke.** Steps 1 and 2 change no runtime code; for step 3, run records of one scratch run show the same counts, plus the new reasons.

## 6. Method limits

- Duplication scan: 8-line windows of normalised lines, excluding `calibration` and `measure*`; it finds copy-paste, not twin rules (TD-05 was found by name pairing and is a lower bound).
- Test timings and flake rates were not measured (nothing is run on the host); the figures given are counts of functions and files.
- Route and caller counts are from grep over `src/`; a route called only by an owner script would look callerless.
- Graphify adapter views are stale; fan-in findings (UI primitives, `useProfile`, `ensureApiAvailable`, `application-store.js`, `job-state-store.js`) are healthy hubs, not debt.

- TD-02 follow-up (2026-12-16): `scripts/list-active-groups.js` still reads the legacy `applied_manually` status for its protected set; move it to the application store when phase-2 removal runs.
