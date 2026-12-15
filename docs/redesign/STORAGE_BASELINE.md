# Storage baseline (TD-01), measured 2026-12-15, before any storage change

Purpose: the "before" numbers for the files-or-SQLite decision (Q6, `SHARED_JOB_DB_PLAN.md`; TD-01 in `TECH_DEBT.md`). This document decides nothing and builds nothing. Everything was measured **read-only**: no file under `data/` was written, copied or backed up; writes (single update, Recalculate, history save) were measured as in-memory serialization with the text thrown away.

**Repeat it after a migration, same way:** `.venv/bin/python scripts/measure_storage_baseline.py > after.json` and the Node side `podman run ... node --expose-gc --max-old-space-size=12000 scripts/measure-storage-baseline.js` (command in its header), then compare the same keys. The raw results of this run are in `docs/redesign/storage-baseline-raw/` (timings, counts and bytes only; no id, title or text).

## 1. Conditions

| | |
|---|---|
| Machine | Intel i7-8700 (6 cores, 12 threads), 31.9 GB RAM (17 to 20 GB available during the runs, other containers use about 12 GB), 8 GB swap (unused) |
| Software | Python 3.12.15 (host `.venv`), Node v20.20.2 (the image `node:20-bookworm`; **no `node:sqlite` module in Node 20**, it appears in Node 22.5), SQLite 3.53.1 (the Python module) |
| Data (2026-12-15) | `scored_jobs.json` 283.9 MB, 19,501 to 19,503 rows (the live app changed it by 2 rows between my runs, not me); `job_history.json` 172.1 MB, 20,731 entries; `discovered_jobs.json` 27.9 MB, 4,055 rows; `filtered_ads.json` 8.1 MB. Only these three are above 10 MB among the live stores. In `scored_jobs.json` the ad text (`description`) is 108 MB (38 %), `llmFacts` 22 MB, `engineShadow` 17 MB. |
| Safe margin | MemAvailable 6,000 MB. A separate driver process watched it and would have killed a measuring child below it (it never did). Lowest seen: 7.8 GB (scored 5x). |
| Method | One child process per measurement, one at a time; 1x and 2x three runs (median shown, range in the raw files), 3x/5x/10x one run. Synthetic sizes are made in memory by repeating the records with new ids (deep copies). A scale is skipped when the 1x peak times the scale (+10 %) would cross the margin. |
| Pre-flight | No `.pipeline.lock` holder (`/proc/locks`), no process of a run; the one schedule in `data/config/schedules.json` starts 2026-12-16 03:30 (runs were 12:13 to 14:00 on 12-15). |

**Cold-start caveat.** A fresh process is **not** a cold filesystem cache. The page cache was not dropped (not allowed), the files were cached, so "read" below (60 to 700 ms for 170 to 280 MB) is memory speed. A real first read from this machine's disk is slower by an amount not measured here. Peak memory is the process's maximum RSS; `children` is the largest forked worker.

## 2. Results at today's size (1x), medians

**Load (1, 5)**

| | read | parse | peak RSS | notes |
|---|---|---|---|---|
| `scored_jobs.json` (Python) | 112 ms | 1,543 ms | 1.8 GB (+0.9 GB in a forked worker of the serializer) | RSS after parse alone 0.66 GB |
| `scored_jobs.json` (Node, `JSON.parse`) | 623 ms | 754 ms | heap +606 MB | |
| `job_history.json` (Python) | 66 ms | 706 ms | 0.96 GB | |

**Jobs list (2), Node route `handleJobsListRequest`, real code, view check off**

| | median |
|---|---|
| Cold: build the index (Python reads the ledger and builds 34,269 rows in 6.8 s; Node reads and imports the scored file; Node RSS afterwards 2.6 GB) | **11.2 s** (range 11.2 to 12.9) |
| Any warm request: first page 0.82 s, second page 0.58 s, Search term 1.09 s, Search+Location 0.74 s, sort by title 0.82 s, Recommended window 0.71 s, ids-only 0.79 s, counts-only 0.76 s, History 1.34 s | **0.6 to 1.4 s each** |

Every request, even page 2 or the counts, recomposes the whole list (`composeJobList`, overlays, filters, window, sort in JS over all rows: `scripts/job-list.js:333-350` calling `queryJobList`); nothing is kept per filter. The cold build repeats on **every scoring write** that touches one of the five heavy files (`job-list.js:174-202`, revision = size and mtime). This is not file I/O: reading and parsing are about 1.5 s of the 11 s.

**Single-job update (3)**, in memory, excluding the real disk write

| | whole-file serialize | bytes that would be rewritten |
|---|---|---|
| `scored_jobs.json`, production serializer `fast_json.dumps_scored` (8 processes) | 2.3 s | 283.9 MB |
| the same with plain `json.dumps(indent=2)` (what `import_job_url.py:238` uses for a manual add or delete) | 4.2 s | 283.9 MB |
| `job_history.json`, `json.dumps(indent=2)` (`job_history.py:146`) | 1.5 s | 172.1 MB |

Derived (not measured as one step): a manual add today reads and parses the whole scored file (about 1.5 s), merges one row, serializes it (4.2 s) and replaces the file, all under the global pipeline lock, to change one row. The pre-rescore backup adds a sha256 pass of the same size (0.7 s) plus a copy and a read-back (disk, not measured).

**Recalculate scores (4)**, `run_scoring.py` path without writing: load, `score_jobs` (the transform), build, serialize

| step | time |
|---|---|
| storage in: discovered 0.11 s, ledger 0.77 s, intelligence ~0 | 0.9 s |
| **transform: `score_jobs`, 19,493 rows, 8 forked processes** (Fit, Eligibility, caps) | **218.2 s** |
| storage out: serialize 2.2 s, hash 0.6 s | 2.9 s |
| total wall (child process) | 223 to 227 s; peak RSS 1.6 GB (+0.9 GB worker) |

Storage is about 1.7 % of Recalculate; the transform is 98 %. The repo's own number for a whole pass is 295.6 s (`ROADMAP.md:44`; it includes the stamps, which I left out because they read private caches). Not measured: the disk write of 250 MB, the backup copy of the old file (read, write, read back), fsync, rename.

**History load and filter (5)**: the list's Python read of every ad (`all_ads.py`: read ledger 0.79 s, read filtered 0.05 s, **build rows 5.84 s**, serialize the 23.9 MB answer 0.13 s). A plain scan filter over the held ledger (open and seen since a date) takes 5 ms; the 5.8 s is classification in Python, not storage.

## 3. Growth curve (7)

Times in seconds, medians (1x, 2x) or single runs. "x" is today's data multiplied in memory. Peak RSS in GB. `-` = not run.

| metric | 1x | 2x | 3x | 5x | 10x |
|---|---|---|---|---|---|
| scored: parse | 1.5 | 2.8 | 4.1 | 7.3 | - (>14, extrapolated) |
| scored: serialize (production) = single update | 2.3 | 4.5 | 7.0 | 12.2 | - (~24) |
| scored: bytes rewritten per single update | 284 MB | 568 MB | 852 MB | 1.42 GB | - (2.8 GB) |
| scored: peak RSS | 1.8 | 3.6 | 4.9 | 8.1 | skipped: predicted 20 GB, 19.8 GB available |
| history: parse | 0.7 | 1.1 | 1.8 | 2.9 | 5.7 |
| history: serialize = single update | 1.5 | 3.0 | 4.4 | 7.7 | 14.7 |
| history: peak RSS | 1.0 | 1.9 | 2.8 | 4.7 | 9.4 |
| list: python all-ads read (build rows) | 5.8 | 11.5 | 17.2 | 28.8 | 56.5 (total 65.9 wall) |
| list: Node warm first page | 0.73 | 0.96 | - | 3.1 | - (~5, extrapolated) |
| list: Node warm search / sort / recommended / history | 0.77 / 0.61 / 0.50 / 0.78 | 1.3 / 1.1 / 0.93 / 1.4 | - | 2.6 / 2.5 / 2.3 / 4.4 | - |
| list: Node heap, index only | 1.3 GB | 1.7 | - | 2.9 (a lower bound, see below) | - |
| recalc: `score_jobs` | 218 | 435 | 651 | 1,168 (19.5 min) | skipped: predicted 17.6 GB (~39 min, extrapolated) |
| recalc: storage in + out | 3.8 | 5.4 | 7.8 | 12.1 | - |
| recalc: peak RSS | 1.6 | 3.1 | 4.6 | 7.6 | - |

**Shape: linear, none worse.** Per 1x: parse 1.4 s, serialize 2.3 s (scored) and 1.5 s (history), Python row build 5.7 s, scoring 218 s, Node request 0.5 s; peak memory 1.6 to 1.8 GB (scored, Python) and 0.9 GB (history) per 1x. Nothing is quadratic, but every cost is proportional to the **whole** data, including for a one-row change.

Node memory in the synthetic list is a **lower bound**: the copies share string values, so the heap grew 0.4 GB per 1x between 2x and 5x, while a real larger file would be nearer the first 1x (1.3 GB). The Node route's own measured peak for one cold build is 2.6 GB RSS.

**Where this server stops being usable** (my judgement from the numbers; thresholds are mine, not the owner's):

| limit | reached at about | evidence |
|---|---|---|
| A list click takes over 2 s (0.5 s per 1x, 0.7 s today) | **3x to 4x**, 60 to 80 thousand ads | measured 3.1 s at 5x |
| Rebuild after each scoring write over 30 s (11 s today, grows 5.7 s per 1x in Python plus the Node import) | 3x to 4x | extrapolated from the history_filter curve |
| Node default heap limit 4,144 MB (no `NODE_OPTIONS` in `Dockerfile` or compose; measured here) | **3x (index 1.3 GB per 1x, a rebuild keeps the previous index alive: `job-list.js:253-266`) to 8x (lower bound)** | one build peaked at 2.6 GB RSS today, so a rebuild next to the old index is already about 80 % of the limit (estimate; not tested live) |
| Python reader hits its 60 s timeout (`scripts/job-all-read.js:18`, `TIMEOUT_MS`) | about 10x (58 s of work measured at 10x) | measured |
| Recalculate: 3.7 minutes today, 20 minutes at 5x | not a limit by itself; it is CPU scoring, unchanged by any storage engine | measured |
| RAM: 1.6 GB per 1x for a Python write path | 10x (16 GB) is the largest this machine can hold with the other containers | extrapolated |

## 4. Bottlenecks, ranked by what the owner feels

1. **Every list request is O(all ads)** and nothing is cached per filter: 0.6 to 1.4 s a click at 1x. File format is not the cause; the composition is.
2. **The index rebuild (11 s) after every scoring write**, and Python's row build (5.8 s) is most of it.
3. **Write amplification**: one status, one manual job or one score change rewrites 284 MB (scored) or 172 MB (history), serialized in 1.5 to 4.2 s plus disk and the global lock. Cost per change grows with the data, not with the change.
4. **Recalculate is compute-bound** (218 s, 98 %): storage choice does not help it.
5. Memory: Node default heap is the first hard wall (see table).

## 5. Indicative SQLite comparison (8)

**Indicative only.** Python's built-in `sqlite3`, `:memory:`, loaded from the same rows (typed columns for what the list filters on, the full row as one JSON text column, `WITHOUT ROWID`, one connection). It does **not** measure persistence, durability (fsync, WAL), disk I/O, a second writer, or the cost of rewriting the Node list logic as SQL. A Node comparison was not run: Node 20 has no `node:sqlite`; `better-sqlite3` would be a new dependency, which was out of scope.

| 1x (19.5 k rows) | median | 10x (195 k rows) |
|---|---|---|
| create and insert (includes JSON text of each row) | 1.9 s | 20.2 s |
| build 4 indexes | 37 ms | 466 ms |
| list page (open, score at least 70, order by score, limit 50; index) | **0.6 ms** | 0.6 ms |
| title search `LIKE '%manager%'`, ordered, limit 50 (stops after 50 hits, so not a worst case) | 0.6 ms | 0.7 ms |
| recommended count | 0.08 ms | 0.9 ms |
| one full row by id | 0.01 ms | 0.02 ms |
| **single-row update** (column and the JSON text) | **0.04 to 0.1 ms** | 0.1 ms |
| sort by title (no useful index, scans rows that carry the text) | 205 ms | 2.3 s |
| counts by provider (full scan; no covering index) | 203 ms | 2.2 s |
| the same list page by a Python scan of the held list | 7.4 ms | 923 ms |
| database size / process RSS | 272 MB / 0.9 GB | 2.7 GB / 8.5 GB |

Reading: a point change costs 0.1 ms instead of 2 to 4 s and 284 MB, and an indexed list page is constant in size. The two scans (200 ms, 2.2 s) show the design lesson: with the 14 KB row inline, a full scan reads everything; the ad text and facts must live in a separate table or the queries need covering indexes. The 0.6 ms is the **query**, not the route: today's 0.6 to 1.4 s per click is JavaScript composition; SQLite removes it only if that composition becomes queries.

## 6. Concurrent write risk (6), from the code, no live test

How writers are kept apart today:

- **One cross-process lock for every Python writer of the job files**: `flock` on `data/jobs/.pipeline.lock` (`python/job_scoring/pipeline_lock.py:1-10, 41-47`), held for a whole run and handed to child steps by file descriptor. Taken by `run_scoring.py:204-210`, `import_job_url.py:394-397` (manual add, edit, delete, which also read-modify-write the whole scored file, `:225-238`, `:280-289`), `enrich_jobs.py:824-827`, `run_tailor.py:331-334`, `run_rescrape.py`, `run_pipeline.py`. Restore from a backup holds it through `run_rescrape.py hold` (`:21`).
- **Atomic replace per file**: temp file, fsync, `os.replace` (`atomic_write.py:30-49`), so a reader never sees half a file.
- **Two files that must agree** (ledger and the discovered view) use a generation number and a second lock, `.view.lock`, with recovery on read (`view_guard.py:1-21, 245`): a hand-built two-file transaction.
- **Node stores** (`job-state.json`, the application store) use an **in-process promise-chain lock** (`job-state-store.js:59-63`, `application-store.js:267-273`) plus a per-ad compare-and-set (`baseEntry`, `job-state-store.js:105-120`).

Where two writers could lose or overwrite data:

1. **The whole-file replace has no version check.** `job_history.save` (`job_history.py:144-146`) and `write_text_with_backup` (`run_scoring.py:425`) write whatever the process loaded, with no compare of the file's generation or mtime. Safety is entirely "everyone takes the lock". A new writer that forgets it, or a read-modify-write that releases the lock between read and write, silently drops another writer's rows. Today's long window: a Recalculate reads at its start (`run_scoring.py:234-235`) and writes about 4 minutes later (`:425`); correct only because the lock excludes all other writers for those minutes (so a manual add during a re-score is refused with exit 75, `import_job_url.py:396-397`).
2. **The Node locks cover one process only.** `job-state-store.js:59-63` and `application-store.js:267-273` do not exclude a second Node process or any Python code; the `baseEntry` check covers the lost update between browser tabs but only inside that process. Today there is one server process, so this holds by deployment, not by design; a second instance on the same data folder would lose updates.
3. **Readers take no lock.** The Node list reads the files at different instants (`revisionOf` stats five files, then the Python child and `readScored` read them later: `job-list.js:188-202, 207-230`). During a commit it can combine the scored file of one run with the ledger of another; the next request sees a different revision and rebuilds, so the effect is a transient mixed list, not stored damage.
4. **The two-file commit is not atomic** (ledger then view); recovery exists (`view_guard.py`) but it is application code that every reader must call (`ensure`).
5. **The browser is still a second master** for jobs and notes (TD-02), outside this analysis.
6. **Crash during a 284 MB write**: atomic replace leaves the old file or the new one; the cost is the full rewrite and, for a re-score, the three 241 to 284 MB backups.

A database moves points 1, 2, 4 and 6 into transactions and row-level writes; points 3 and 5 stay application design.

## 7. Benchmark storage findings (opened in `~/holojob-eval/benchmarks/`)

| solution | engine, schema, indexes | migrations | multi-user | source |
|---|---|---|---|---|
| **job-ops** | SQLite file `jobs.db` through better-sqlite3 and drizzle, `journal_mode = WAL`; `jobs` table with `tenant_id`, `user_id`; unique index on tenant, user, job URL; indexes on tenant+user+status and tenant+discovered_at | hand-written `migrations` array and `ALTER TABLE ... ADD COLUMN tenant_id ... DEFAULT 'tenant_default'` | tenants, users, memberships tables | `orchestrator/src/server/db/index.ts:9-22`; `db/schema.ts:303-314`; `db/migrate.ts:21, 90, 187-211` |
| **CareerPulse** | SQLite through aiosqlite, `PRAGMA journal_mode = WAL`, foreign keys on; indexes on dedup hash, URL, job id of scores, sources and events; a sqlite-vec extension loader | additive: `PRAGMA table_info` then `ALTER TABLE ADD COLUMN` | a `user_id` column in 36 places | `app/database.py:186-188, 296-310, 482, 588-616, 95` |
| **JobSync** | **Postgres** through Prisma (moved from SQLite; a one-time SQLite import was shipped, then removed); `Job` model keyed by `userId` with indexes on user+status, user+discovery status, user+automation | Prisma migrations (`00000000000000_init_postgres`) | every row has `userId` | `prisma/schema.prisma:11-12, 437-484`; `CHANGELOG.md:8, 51`; `docker-compose.sqlite-import.yml`; `backup-db.sh` (pg_dump) |
| **ApplyPack** | **Postgres** through Prisma; `Job` unique on company+external id, GIN indexes on countries and regions, indexes on status+fetched, pipeline stage; scores per job and profile | 118 Prisma migration folders | per `Profile` | `prisma/schema.prisma:6-7, 252-392, 403-426, 713`; `ls prisma/migrations` |
| **career-ops** | **Files are canonical** (`data/applications.md`, reports); SQLite only as a **derived index**, "never a primary store, not even opt-in" | none for data (files); index rebuilt | single user | `ARCHITECTURE.md:22-24, 54`; `tracker.mjs:13957` |

Deviations to flag: Holojob's direction (SQLite primary) matches job-ops and CareerPulse (embedded SQLite, WAL); it is the **opposite** of career-ops, whose stated reason is that many external readers depend on the files, which Holojob does not have. The two multi-user solutions that outgrew SQLite (JobSync, ApplyPack) went to Postgres; for one user per instance (the Holojob sharing model) that does not apply. None of them keeps tens of MB of ad text in the same row as the filter columns that the list queries. Holojob would be the first to copy the Node 20 limit: no built-in SQLite until Node 22.5 (job-ops and CareerPulse use a native driver or Python's).

## 8. Recommendation

Three options, with what each buys and a scope estimate (mine; the owner decides).

| option | what it fixes | what it leaves | scope |
|---|---|---|---|
| **A. Keep JSON** | nothing | 3x to 4x data is the practical ceiling; Node heap wall at 3x to 8x; every change rewrites 284 MB | 0 |
| **B. Optimise JSON: indexes, one writer** | the click cost (cache the composed view per revision and filter; build id and sort indexes once per index build) and the 11 s rebuild (incremental update on a state or score write); split `description` and `llmFacts` out of the scored file (38 % + 8 % of its bytes) so the list never loads them; one writer service in Node or Python so the lock stops being a convention | per-change rewrite stays proportional to the file (smaller once text is split); no transactions across files; the two-file view commit stays | **M**: about 1 to 2 weeks, mostly in `job-list.js`, `jobListQuery.js` and the scored-file shape; parity tests exist (`jobListParity.test.js`) |
| **C. Migrate to SQLite** (owner's direction) | point changes 0.1 ms and a few KB instead of 2 to 4 s and 284 MB; constant-time indexed pages; crash safety and the multi-file commit become one transaction; one writer enforced by the engine; sharing other instances is a file copy of one database | the 218 s scoring compute; the 0.6 to 1.4 s click unless the list composition is rewritten as queries; needs a driver in Node 20 (no `node:sqlite`; `better-sqlite3` is a new native dependency, or move to Node 22.5+, which is TD-12); text must be in its own table or scans stay at 200 ms to 2 s | **L**: schema and migrations, an importer from the three files with parity proof, Python and Node access layers, rewriting `composeJobList`/`queryJobList` and every Python writer, backup and restore changes, cutover plan: several weeks, Plan Mode |

**Recommendation: C, in stages, with B's cheap steps first.** The numbers say the user-visible pain today (clicks, rebuild) is composition cost, which SQLite alone does not remove, so do the staged order: (1) split ad text from the scored rows and cache the composed view (B, M, immediate gain at 1x); (2) put the ledger and scored rows into SQLite behind one data-access module in Python and one in Node, keeping the JSON files as export and backup format until parity holds; (3) rewrite the list queries as SQL. This follows the owner's direction, removes the write amplification and the lock-by-convention that grow with every ad and every shared instance, and keeps each step testable against the same parity tests. If the owner will not take L now, B alone buys roughly 3x to 4x of headroom, not an order of magnitude.

Not decided here, for the owner: whether Node moves to 22.5+ (built-in `node:sqlite`, TD-12) or adds `better-sqlite3`; whether the discovered view file (derived data) is dropped after the move; the retention for the backups that exist per TD-09.

## 9. What I decided on my own

- Safe margin 6 GB MemAvailable (other containers use about 12 GB; swap unused). Skipped 10x for scored and recalc by prediction; history, history_filter and SQLite ran to 10x.
- Recalculate was measured as `score_jobs` plus load and serialize only; the stamps (profile, job-ops, qualification), the engine shadow and the disk write and backup were left out (they read private caches or write). Marked as not measured.
- Node synthetic rows are deep copies of objects but share strings, so memory is a lower bound; stated above.
- The route was measured with `ensureView` off (the one step that can write) and Settings read from `data/ai/settings.json` without defaults merged (`jobsPageSize` 50).
- Corrected `TECH_DEBT.md` TD-09 (retention exists for some backup kinds, see that item) and the `discovered_jobs.json` row count (4,055, not 15,755).
