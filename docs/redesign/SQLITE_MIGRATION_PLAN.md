# SQLite migration plan (TD-01, with TD-02 and TD-04)

Status: 2026-12-15, branch `list-cleanup`. **Stage 0 (foundations) is built, nothing is cut over** (section 14); the rest is plan. No store reads or writes SQLite, `data/db/` does not exist, nothing is wired into the server or the pipeline. The owner approves the stages, the dependency or Node change (section 5) and the product questions (section 11).

Owner direction (2026-12-15) that this plan follows: Holojob will be shared, each person runs their own instance with their own data; storage moves from whole-file JSON to **SQLite**; PostgreSQL is out of scope; optimising the JSON storage is skipped; deleting old backup copies is a separate topic and this plan deletes nothing.

Sources: `docs/redesign/STORAGE_BASELINE.md` (the "before" numbers; cited as *baseline*), `docs/redesign/TECH_DEBT.md` (TD-01, TD-02, TD-04, TD-09, TD-12), `docs/redesign/data-shapes.md` (store shapes), `SHARED_JOB_DB_PLAN.md` (Q6), the benchmark clones read in place.

## 1. Why, and what it must fix (from the baseline)

| Problem (baseline section) | Today | What the database must give |
|---|---|---|
| A one-row change rewrites a whole file (3) | 2.3 to 4.2 s, 284 MB (`scored_jobs.json`), 1.5 s, 172 MB (`job_history.json`) | a row update, measured 0.04 to 0.1 ms in the indicative test (5) |
| Every list request composes all rows (2, 4) | 0.6 to 1.4 s a click, 11 s rebuild after each scoring write, Node heap wall at 3x to 8x | the list reads rows it shows, not every row; no rebuild |
| Writers are kept apart by convention (6) | Python `flock` with no version check; Node locks per process; two-file commit by hand (`view_guard.py`) | one transaction log and one writer lock enforced by the engine |
| Ad text is 38 % of the scored file (1) | loaded by every reader | a separate table read only for one ad |

Not fixed by a database alone (baseline 4, 5): the scoring compute (218 s of 223 s), and the click time **unless** the list composition becomes queries (stage 4 below is that work, and it is the largest).

## 2. Scope: what moves and what stays JSON

**Rule used.** A collection that is appended to or updated per record, or that grows with the number of ads, moves. A document the owner edits as a whole, or a small config, stays a file: it is readable, diffable, backed up by the existing helpers, and carries no concurrency problem.

### Moves (one database file)

| Store today | Size / writer today | Becomes | Stage |
|---|---|---|---|
| `scored_jobs.json` (284 MB, 19.5 k rows) | Python replaces the whole file (`run_scoring.py`, `import_job_url.py`, `run_rescrape.py`) | `jobs` (typed columns + the rest of the row as JSON text), `job_text` (the ad description), `job_facts` (`llmFacts`) | 4 |
| `job_history.json` (172 MB, 20.7 k entries; `lastImport`, `lastPartial`, `sourceRuns`) | Python `job_history.py` | `job_history` (one row per ad), `history_meta` (key, JSON) | 3 |
| `discovered_jobs.json` (28 MB, 4 k rows) and `filtered_ads.json` (8 MB) | Python discovery / staging | `discovered_jobs`, `filtered_ads` (see open question 2: the discovered file is derived data) | 3 |
| `manual_jobs.json` | Python `manual_jobs.py` | `manual_jobs` | 4 (with `jobs`: a manual add is one transaction) |
| `job-state.json` (status, Keep per ad) | Node `job-state-store.js`, process-local lock | `job_state` | 2 |
| `data/ai/usage-ledger.jsonl` | Python `ai_gate.py` under `.ledger.lock`; Node through its CLI | `ai_ledger` (insert-only) | 2 |
| Paid-answer caches and their journals: `fit3.json`, `jobops-fit.json`, `qualification.json`, reading answers, engine cache, requirement frames, with `paid_journal.py` | Python, whole-file write + append journal to survive a crash | `paid_answers` (feature, key, answer JSON, fingerprint, cost) | 5 |
| Run records (discovery run log, last pipeline run, Re-scrape records) | Python `run_log.py` | `runs` (id, kind, times, status, record JSON) | 3 |
| Application store (`applications.json`, events, folded state) | Node `application-store.js`, process-local lock | `applications`, `application_events`, `application_settings` | 6 (owner may defer, open question 3) |

Sizes of the cache and application stores were not measured here (`data/cache` and the application files are private; the baseline did not read them). The importer's dry run (stage 1) reports them as counts and bytes before anything moves.

### Stays JSON

Profile and intelligence (the browser still mirrors them until STEP5; `auto_backup` rules apply), `data/ai/settings.json`, `pricing-overrides.json`, `data/config/*` (selection, sources, mutes, schedules, watchlist, regional rules, qualification config), CVs, résumés, tailored résumé JSON, outreach, interviews, `data/backups`, calibration and analytics scratch, examples. **Secrets (`data/secrets/`) stay outside the database file on purpose**: the database can then be copied, inspected or shared for support without a key in it.

## 3. Schema proposal

One file `data/db/holojob.db` in its own folder (mode 700; the file 600, created with the private-mode helper before SQLite opens it; SQLite gives `-wal` and `-shm` the same permissions as the main file). The path is injected like `HOLOJOB_DATA_DIR`, so the existing per-test isolation and real-data guard cover it unchanged (a test database lives in the test's temp data dir; any open of the real path fails).

Design points: ids are the existing `jobId` strings; timestamps are ISO-8601 text; booleans are 0 and 1 with `CHECK`; JSON is stored as TEXT and only read and written by application code (no SQL JSON functions: portability); everything the list filters, sorts, counts or joins on is a typed column, everything else is in `row_json`; each JSON-bearing table has `row_version INTEGER` (shape version, section 8) and each updatable table has `rev INTEGER` (row revision, section 6).

```sql
CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL, checksum TEXT NOT NULL);

CREATE TABLE jobs (                          -- the scored row without the ad text and the read facts
  job_id TEXT PRIMARY KEY, identity_url TEXT, match_key TEXT NOT NULL,
  title TEXT NOT NULL, company TEXT, location TEXT, provider TEXT, work_mode TEXT, is_remote INTEGER CHECK (is_remote IN (0,1)),
  posted_at TEXT, first_seen TEXT, last_seen TEXT, closed_at TEXT, is_manual INTEGER NOT NULL DEFAULT 0,
  salary_min_eur INTEGER, salary_max_eur INTEGER, apply_deadline TEXT,
  match_score REAL, match_label TEXT, priority TEXT, jobops_score INTEGER, jobops_current INTEGER,
  qualification TEXT, match_percent INTEGER, apply_recommendation TEXT, blocked INTEGER NOT NULL DEFAULT 0,
  read_status TEXT, ad_language_foreign INTEGER, rank_excluded INTEGER, protected_ad INTEGER,
  scoring_version TEXT, row_json TEXT NOT NULL, row_version INTEGER NOT NULL, rev INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL);
CREATE INDEX jobs_match_key ON jobs (match_key);
CREATE INDEX jobs_list ON jobs (closed_at, jobops_score);        -- Active, ordered by the score
CREATE INDEX jobs_band ON jobs (qualification, match_percent);

CREATE TABLE job_text  (job_id TEXT PRIMARY KEY REFERENCES jobs(job_id) ON DELETE CASCADE, description TEXT NOT NULL, text_hash TEXT NOT NULL);
CREATE TABLE job_facts (job_id TEXT PRIMARY KEY REFERENCES jobs(job_id) ON DELETE CASCADE, fingerprint TEXT NOT NULL, facts_json TEXT NOT NULL, row_version INTEGER NOT NULL);

CREATE TABLE job_history (job_id TEXT PRIMARY KEY, first_seen TEXT NOT NULL, last_seen TEXT NOT NULL, closed_at TEXT,
  absent_runs INTEGER, absent_since TEXT, last_listed_at TEXT, entry_json TEXT NOT NULL, row_version INTEGER NOT NULL, rev INTEGER NOT NULL DEFAULT 0);
CREATE TABLE history_meta (key TEXT PRIMARY KEY, value_json TEXT NOT NULL);   -- lastImport, lastPartial, sourceRuns, version

CREATE TABLE discovered_jobs (job_id TEXT PRIMARY KEY, row_json TEXT NOT NULL, row_version INTEGER NOT NULL);
CREATE TABLE filtered_ads    (job_id TEXT PRIMARY KEY, reason TEXT NOT NULL, row_json TEXT NOT NULL);
CREATE TABLE manual_jobs     (job_id TEXT PRIMARY KEY, row_json TEXT NOT NULL, row_version INTEGER NOT NULL, rev INTEGER NOT NULL DEFAULT 0);

CREATE TABLE job_state (match_key TEXT PRIMARY KEY, job_id TEXT NOT NULL, status TEXT NOT NULL CHECK (status IN ('new','saved','rejected')),
  status_at TEXT, keep INTEGER NOT NULL DEFAULT 0 CHECK (keep IN (0,1)), rev INTEGER NOT NULL DEFAULT 0);

CREATE TABLE ai_ledger (id INTEGER PRIMARY KEY, at TEXT NOT NULL, feature TEXT NOT NULL, provider TEXT, model TEXT, class TEXT NOT NULL,
  cost_usd REAL NOT NULL, tokens_in INTEGER, tokens_out INTEGER, outcome TEXT NOT NULL, row_json TEXT NOT NULL);
CREATE INDEX ai_ledger_at ON ai_ledger (at);

CREATE TABLE paid_answers (feature TEXT NOT NULL, answer_key TEXT NOT NULL, fingerprint TEXT, answer_json TEXT NOT NULL, cost_usd REAL,
  created_at TEXT NOT NULL, row_version INTEGER NOT NULL, PRIMARY KEY (feature, answer_key));

CREATE TABLE runs (run_id TEXT PRIMARY KEY, kind TEXT NOT NULL, started_at TEXT NOT NULL, finished_at TEXT, status TEXT, record_json TEXT NOT NULL);
-- stage 6: applications (application_id PK, job_id, status, ... record_json), application_events (event_id, application_id, at, type, event_json), application_settings
```

The column list of `jobs` is a first cut from the fields the list code reads (`jobListQuery.js`, `jobListView.js`, `recommendedWindow.js`, `fitTier.js`); the exact set is fixed in stage 0 by reading those modules, not by guessing here. Owner-only fields (manual-job notes, extra links, source URL, application notes, recruiter data) live in `row_json` of tables that no payload builder reads; the data-access layer keeps the existing field whitelists (`SCORING_FIELDS`, `summarizeJob`) and a test (the canary pattern of `manualScoring.test.js`) fails if a repository function that feeds a model call returns them.

Why the ad text is separate: the indicative test (baseline 5) showed that a 14 KB inline row makes every full scan read everything (200 ms to 2.2 s). With `job_text` apart, a scan reads only `jobs`.

## 4. Data-access layer (portable SQL)

Two thin modules, one per runtime, same shape: `scripts/db/` (Node) and `python/storage/` (Python). Each has:

- **`connect(path)`**: the only place that knows SQLite: opens, runs the pragmas (section 6), checks `sqlite_version() >= 3.35` (the floor used here: `ON CONFLICT ... DO UPDATE`, `RETURNING`), and refuses a database whose `schema_migrations` is newer than the code (section 8).
- **`tx(mode, fn)`**: `'read'` (one snapshot), `'write'` (`BEGIN IMMEDIATE`, commit on return, rollback on throw, bounded retry on `SQLITE_BUSY` after the busy timeout).
- **One repository per table** (`jobs.get`, `jobs.upsertMany`, `jobState.set(matchKey, patch, expectedRev)`, `aiLedger.append`, `paidAnswers.put`, ...): the only code that contains SQL. Callers never build SQL.
- **The schema and migrations are `.sql` files in one folder** (`db/migrations/0001_*.sql`, ...), read by both runtimes; either runtime can apply them (the first to start does, under the write lock), so the two sides cannot disagree about the schema.

**Test isolation is mandatory (owner decision 2026-12-15).** The JS `fs` wrapper of the test guard (`tests/js/setup/realDataGuard.js`) does not see the native driver's file access, so a test that opens the real database would pass the guard unseen. Therefore **`connect()` itself refuses the real database path when it runs under test**, in both runtimes: Node (`scripts/db/driver.js` / `connect`) when `VITEST` or the test data folder variable is set, Python (`connect` in the data-access package) when `PYTEST_CURRENT_TEST` or `HOLOJOB_DATA_DIR` points to a test folder; the real path is the repo's `data/db/` and `/srv/holojob/data/db/`, resolved with symlinks followed, so a relative path, a `..` or a link does not get around it. Tests prove it: one JS and one Python test call `connect` with the real path (and a symlink to it, and a `..` form) and expect the refusal, and that no file was created. The refusal is in the code path every caller uses, not in a test helper.

**Portable-SQL rules** (a checklist for review, and a test greps the repositories for the forbidden items): standard column types only (`INTEGER`, `REAL`, `TEXT`); no `AUTOINCREMENT`, `WITHOUT ROWID`, `INSERT OR REPLACE`, `GLOB`, `PRAGMA` or `rowid` outside `connect`; **`STRICT` tables are allowed where useful** (owner decision 2026-12-15: column types are then enforced by the engine; the schema file is the only place that says it, and a move to another engine drops the keyword and keeps the `CHECK`s); upsert as `INSERT ... ON CONFLICT (key) DO UPDATE` (accepted by SQLite 3.24+ and PostgreSQL); `RETURNING` only where needed; placeholders written `?` and translated in one function; text matching with `lower(col) LIKE ?` over values already folded by `text_utils.fold` (no engine-specific collation); no triggers or views that carry logic; ordering always explicit with a tie-break (`ORDER BY score DESC, job_id`); dates compared as ISO text.

**If the engine ever changes** (one paragraph, no comparison): the change is confined to `connect` (driver, pool, pragmas, placeholder style), the two retry-on-busy lines in `tx` (the engine's lock error code), the migration runner's handling of `ALTER TABLE` (SQLite cannot drop or retype a column in place; another engine can), and a review of `LIKE` case behaviour and of integer/real affinity (SQLite does not enforce column types the way a server database does, so the `CHECK` constraints and the import verification are what hold the types). Repositories, schema files and callers do not change.

## 5. Node driver: findings and recommendation

**What the container runs.** The runtime image is `python:3.12-slim-bookworm` with Node installed from NodeSource, the frontend stage and the test container are `node:<line>-bookworm`. **Until 2026-12-15 that line was 20** (baseline measured `v20.20.2`; Node 20 has no `node:sqlite` and is past end of life, TD-12); the TD-12 commit moved every pin to the 26 line (fallback 24, see `TECH_DEBT.md`), and the owner builds and deploys the image.

**How the benchmarks do it** (read in place, nothing copied):

| Solution | Driver | Source |
|---|---|---|
| job-ops | **`better-sqlite3` `^11.6.0`** with `drizzle-orm`; `new Database(path)`, `journal_mode = WAL`; the repo pins **Node 22.22.1** (volta); `foreign_keys` toggled by hand during table rebuilds | `job-ops/orchestrator/package.json:61`, `:69`; `job-ops/package.json:36`; `job-ops/orchestrator/src/server/db/index.ts:9-22`; `db/migrate.ts` (the `PRAGMA foreign_keys` pairs) |
| CareerPulse | Python **`aiosqlite`** (Python, so not a Node comparison); `foreign_keys = ON`, `journal_mode = WAL`; additive migrations by `PRAGMA table_info` then `ALTER TABLE ADD COLUMN`; no busy-timeout setting found | `CareerPulse/pyproject.toml:8` (`aiosqlite>=0.20.0`); `CareerPulse/app/database.py:182-190` |

Both open one WAL database per process; neither shares one file between a Node and a Python process, so **the two-runtime case in section 6 has no benchmark precedent** and is this plan's own design.

**Decision (owner, 2026-12-15): the driver is the built-in `node:sqlite`, on the Node line chosen by the TD-12 upgrade, behind a one-file adapter (`scripts/db/driver.js`). `better-sqlite3` is not used.** The earlier recommendation of `better-sqlite3` on Node 20 is withdrawn: Node 20 is end of life and is being replaced anyway (stage order below), which removes the argument that the storage move must not wait for a Node upgrade.

**What the decision rests on.** `node:sqlite`: `DatabaseSync` / `StatementSync`, synchronous; no flag needed from Node 22.13 and 23.4; the owner states its stability as **1.2 (release candidate)** on the chosen line, so the API is close to final but not frozen. No `transaction()` helper: the repositories write `BEGIN IMMEDIATE` / `COMMIT` through `tx`, which this plan needs anyway. It uses the SQLite that Node bundles. **Verified on 2026-12-15 on the Node 22 image present on the server (v22.23.5, SQLite 3.54.1):** `scripts/smoke-node-sqlite.js` opens a database, sets WAL, creates a `STRICT` table, takes a `BEGIN IMMEDIATE` write lock that a second connection is refused while it is held, commits and reads back. The same script is the check for the chosen line (Node 26 or 24; see TD-12 in `TECH_DEBT.md`). Not verified: the stability level itself (stated by the owner, not read from the documentation here) and behaviour on the final Node line, which needs the image pulled.

| | `node:sqlite` (chosen) | `better-sqlite3` (dropped) |
|---|---|---|
| Node change | the TD-12 upgrade to 26 (or 24) | none |
| New dependency | none; `package.json` stays as it is; `npm ci --omit=dev` fetches nothing new | one native runtime dependency with a build-time download and a possible compile |
| API stability | 1.2 release candidate; the adapter is the one place to follow a change | stable |
| Same SQLite as Python | the version Node bundles (3.54.1 on Node 22.23.5); Python uses the Debian system library (bookworm ships 3.40.x, check in the image); both read one file, so the `>= 3.35` check in `connect` is what guarantees the common feature set, and `STRICT` (3.37) raises that floor to **3.37** for both runtimes: `connect` checks it, and the image's Python SQLite must be verified against it before any `STRICT` table is created | its own bundled version |

**The adapter** (`scripts/db/driver.js`, one file) is the only code that imports `node:sqlite`: open, pragmas, `prepare`, `run`/`get`/`all`, `exec`, `close`, the busy-error mapping and the test-isolation refusal above. A change of the Node API, or a later move to another driver, is a change of that file.

**Consequence.** No `package.json` dependency and no lockfile change for the driver; the image needs the Node of the upgrade (stage order below); if the chosen line still prints an ExperimentalWarning, the adapter filters that one warning by its name and leaves every other warning visible. Stage 0 of this plan is built (section 14); nothing is cut over.

## 6. Two runtimes, one file: concurrency design

**Pragmas** (set in `connect`, both runtimes): `journal_mode = WAL` (readers never block the writer and the writer never blocks readers; the setting is persistent in the file); `busy_timeout = 30000` (a writer waits for the lock instead of failing; tuned in stage 0 against the longest legitimate write); `foreign_keys = ON`; `synchronous = FULL` (the WAL is synced at each commit; `NORMAL` could lose the last commits on power failure, which for paid answers and the ledger means paid money forgotten; commits are batched, so the cost is small); `wal_autocheckpoint` default. WAL needs both processes on the same host and the same local filesystem: true today (one container, one bind-mounted `data/`), and a rule for the future (the database folder is never on a network share).

**Transaction rules** (each is a code-review item and has a test where it can):

1. **Every write is `BEGIN IMMEDIATE`.** The write lock is taken at the start, so a conflict shows up as a wait (the busy timeout), never as a failure halfway through a read-then-write upgrade (`SQLITE_BUSY_SNAPSHOT`).
2. **Transactions are short.** No model call, no network, no subprocess and no file write inside one. Batch writes are chunks (for example 500 rows) each in its own transaction.
3. **A read is one snapshot.** A list request or a status question reads inside one read transaction, so it never sees the scored rows of one run with the ledger of another (baseline 6, point 3).
4. **No read transaction lives longer than a request** (a long reader holds back WAL checkpoints and the file grows). After a long run, one `wal_checkpoint(TRUNCATE)` at the end.
5. **Long computation never holds the lock, and a Recalculate becomes visible all at once (owner decision 2026-12-15).** Scoring (218 s) reads rows in a snapshot and computes outside any transaction. **A Recalculate writes its results in one short transaction at the end**, exactly like today's whole-file replace: until that commit every reader sees the old scores, after it every reader sees the new ones, and no list, count or export ever mixes old and new scores during a run. Short means a bulk write of already-computed rows (no computation, no model call, no file write inside); its length is measured on the full database in stage 0 and stage 4 and reported, because rule 2 (short transactions) and this rule pull against each other and only the measurement says whether the writer wait seen by the browser's single-row writes stays acceptable (they wait for the busy timeout, never fail). Ordinary pipeline writes (discovery import, a single step's output that is not a Recalculate) stay chunked with the row-revision check below. A Recalculate that dies before the commit leaves the old scores untouched.
6. **Optimistic row revision.** A writer that read `rev = r` writes `UPDATE ... SET ..., rev = rev + 1 WHERE job_id = ? AND rev = ?`; zero changed rows is a conflict the caller handles (re-read and retry, or report). This replaces the browser-facing `baseEntry` check and covers every writer, including a Python one.
7. **Owner state is not rewritten by the pipeline.** Scoring writes `jobs`, `job_text`, `job_facts`, `paid_answers`; it never writes `job_state` or the application tables. This is the structural reason a status change made during a 4-minute Recalculate cannot be lost.

**Who writes what** (a statement of ownership, not a lock: any writer is safe at the engine level, but scoring decisions stay in Python by the architecture rule "the model marks facts, the code scores"):

| Table | Python | Node |
|---|---|---|
| `jobs`, `job_text`, `job_facts`, `manual_jobs` | writes (discovery import, scoring, manual add / edit / delete, Re-scrape) | reads |
| `job_history`, `history_meta`, `discovered_jobs`, `filtered_ads`, `runs` | writes | reads (`runs` also appended by `run-rescrape.js` through the Python CLI, as today) |
| `ai_ledger` | writes (`ai_gate.py`, the only budget decision) | through the gate CLI, never directly |
| `paid_answers` | writes | reads (to show answers) |
| `job_state` | reads (protected-ad checks) | writes |
| `applications*` (stage 6) | reads | writes |

**How this closes the two gaps in baseline section 6.** *Python `flock` without a version check* (points 1 and 4): there is no whole-file replace left to overwrite another writer's rows; each write is a transaction on rows with a revision check, and the ledger-and-view two-file commit becomes one transaction (`view_guard.py` and `.view.lock` become unnecessary). *Node locks per process* (point 2): the in-process promise chains in `job-state-store.js` and `application-store.js` are replaced by the database's write lock, which is cross-process, so a second Node process, a Python writer or a future second instance on the same file cannot lose an update. **The flock on `.pipeline.lock` stays for one reason only:** it is the product rule "one job run at a time" (`BUSY_MESSAGE`, exit 75), not a data-integrity device any more. Its fd hand-down to child steps can be removed later; that is a separate cleanup, not part of the migration.

**AI gate.** The budget check, the reservation and the ledger insert become one `BEGIN IMMEDIATE` transaction in Python (today `fcntl.flock` on `.ledger.lock`, `ai_gate.py:543-547`). Node keeps calling the CLI, so there is still one decision point. Settings (`data/ai/settings.json`) stay a file.

## 7. Migration strategy (no backups needed; the JSON files stay untouched until cutover)

**Principle.** Until the cutover of a store, the JSON file is the master and is only read. The database is built next to it and is disposable. The importer opens the JSON files read-only and never writes under their folder except its own new files.

1. **Importer** `scripts/import_to_sqlite.py` (Python: it owns the serializers and the row logic). Reads the JSON stores, writes `data/db/holojob.db.new` (a new file; refuses to overwrite an existing one), one transaction per table, in dependency order. Modes: `--dry-run` (counts and bytes per table, rows missing a required field: this is also the TD-04 checker), `--confirm` to write. Idempotent: running it again builds a fresh `.new` file. No model call, no network, prints counts and ids only (CLAUDE.md rule).
2. **Verification** `scripts/verify_sqlite.py`, run by the owner before any cutover; it passes only if all of these hold:
   - **Row counts** per table equal the counts of the JSON source (jobs 19.5 k, history 20.7 k, ledger lines, answers, ...).
   - **Field-level round trip:** for every row, `canonical_json(row rebuilt from the database)` equals `canonical_json(row from the JSON)` (the rebuilt row is columns + `row_json` + `job_text` + `job_facts`); the report is the number of equal rows and the **ids** of any that differ, never their values. A table-level checksum (sha256 over the sorted per-row hashes) is printed for both sides.
   - **Paid data exactness:** `ai_ledger` row count and the sum of `cost_usd` equal the JSONL file; `paid_answers` count per feature equals the cache files'.
   - `PRAGMA integrity_check` is `ok`, `PRAGMA foreign_key_check` is empty.
   - **Same list:** the composed list from the database path and from the JSON path give identical Recommended window ids, Active ids and counts, using the read-only comparison pattern of the Legacy cleanup and the existing parity tests (`jobListParity.test.js`, `view-generation.json`).
3. **Shadow period (stage 3 to 4, per store):** JSON remains the master. After each run the importer's incremental mode refreshes the database (rows whose hash changed). The Node list reads the database; if the database is missing or older than the files, it falls back to the JSON path. Rolling back at this point is deleting `holojob.db`: nothing was lost because nothing but a derived copy was written.
4. **Cutover of one store** (with no run in progress; the pipeline lock is taken for the whole window): (a) stop writers (no run holds the lock, Node routes for that store answer 503 for the moment); (b) final import and verification as above; (c) set `HOLOJOB_STORE_<NAME>=sqlite` in the settings file the repositories read (`data/config/storage.json`, a small JSON file, not an env var, so no container recreate is needed); (d) smoke test: one read and one write through each route; (e) release the lock. The JSON file is **not modified, moved or deleted**: it stays as the frozen state at cutover.
5. **A failed cutover returns to the untouched JSON.** If any step up to (c) fails, the flag is not set, the database is ignored, and the JSON files, which no code wrote, are exactly as before; the only action is to delete `holojob.db.new`. After (c), **rollback is two steps in a fixed order (owner decision 2026-12-15): first the reverse export `scripts/export_from_sqlite.py` writes the store's JSON files (`*.json.from-db`, next to the old ones, never over them), then its verification passes (the same count, field-level round trip and exactness checks as the forward verifier, run in the other direction), and only then is the storage flag flipped back to `json`.** If the export or its verification fails, **there is no rollback**: the flag stays on `sqlite`, the database stays master, nothing is flipped, and the failure is shown on the Activity screen with its reason (the owner cannot read logs). This is deliberate: flipping back without a verified export would silently drop the writes made since the cutover. The window in which a store has only the database as its truth is the time it was master, which is why the order starts with the two small stores.
6. **Cleanup** (stage 7): after an agreed period without rollback, the JSON read and write code of the moved stores is removed; the files themselves are the owner's to delete (the backups topic), this plan deletes nothing.

### Stages, order and size

| # | Stage | Content | Size | Why this order |
|---|---|---|---|---|
| 0 | Foundations (**built 2026-12-15, section 14**) | `db/migrations` runner, `connect`, `tx`, the repository skeleton in Node and Python, the driver adapter, tests with a temp database (isolation guard covers the path), the portable-SQL check, the `jobs` column list fixed from the list modules. **Needs the owner's driver decision** (section 5). | M | nothing moves; everything after depends on it |
| 1 | Importer and verifier (**built and validated on the real data 2026-12-15, section 15**) | `import_to_sqlite.py` (dry run first), `verify_sqlite.py`, `export_from_sqlite.py`, run on a temp copy in tests with synthetic data; the owner runs the dry run on real data (counts only). Doubles as the TD-04 drift report. | M | gives the numbers before any decision about the big stores |
| 2 | `job_state` and `ai_ledger` (**built and cut over on the real data 2026-12-15, section 16**) | Smallest stores, one per runtime, both with an exact check (row count; ledger cost sum). Removes the Node process-local lock for job state and the `.ledger.lock` for the ledger. | M | a first real cutover with a tiny blast radius; proves the two-runtime locking in production |
| 3 | History, discovered, filtered, runs (**shadow mode built and run on the real data 2026-12-15, section 18; master mode and cutover of filtered_ads and job_history built on temp data, section 20; discovered_jobs stays a derived file and runs stays files**) | `job_history` (172 MB), `history_meta`, `discovered_jobs`, `filtered_ads`, `runs`; `view_guard` two-file commit becomes one transaction; the list's Python all-ads read (5.8 s) reads the table. | L | the first large store; shadow mode first |
| 4 | Scored jobs and the list (**scored and manual jobs in shadow built 2026-12-15, section 21; the gain needs the slim index and the master cutover, not built**) | `jobs`, `job_text`, `job_facts`, `manual_jobs`. **4a:** rows come from SQL into the current JS composition (memory down by the ad text, parse time gone). **4b:** filters, sort, counts and the Recommended window as queries; the 11 s rebuild disappears. | L (4a M, 4b L) | the stage that fixes what the owner feels (baseline 4); 4b is the rewrite the baseline warned about. **4a runs in the staged migration; 4b runs after stages 5 and 6** (order of work below) |
| 5 | Paid answers | `paid_answers`; the answers are committed when they are paid for. **`paid_journal.py` and its overlay stay until the replacement is proven to give at least the same protection**, including the crash test in "Paid data" below; only then are they removed. | M | after the large stores because the answers are money; verified by exact counts and the crash test |
| 6 | Application store | `applications*`; delete-manual-job refusing "the application store names the job" becomes one transaction across tables. | M | optional, owner may defer (open question 3) |
| 7 | Cleanup and re-measure | Remove the JSON paths of moved stores, reduce the flock to run exclusion, update docs, repeat the baseline (section 10). | S | last |

Total: S 1, M 4 to 5, L 2 (three if 4b is counted separately). Sizes are the author's estimate in the repository's S / M / L sense, not hours.

### Order of work (owner decision, 2026-12-15)

| Step | Work | Plan stage |
|---|---|---|
| 1 | **Node upgrade** (TD-12): Node 26, or 24 if 26 fails; the runtime only, no SQLite code | before stage 0 |
| 2 | **API handler split** (TD-03, Package A in `TECH_DEBT.md`): route modules, no data change | before stage 0 |
| 3 | **SQLite foundations, schema, adapter** (`scripts/db/driver.js`, `connect`, `tx`, migration runner, isolation refusal) | stage 0 |
| 4 | **Backup, importer, verifier, rollback** (snapshots, `import_to_sqlite.py`, `verify_sqlite.py`, `export_from_sqlite.py`) | stage 1 |
| 5 | **Staged migration**, store by store, each with its own verified cutover | stages 2, 3, 4a, 5, 6 |
| 6 | **SQL list queries** (filters, sort, counts, window as queries) | stage 4b |
| 7 | **Post-migration benchmark** (section 10) | first part of stage 7 |
| 8 | **Legacy JSON cleanup** (remove the JSON read and write paths of moved stores) | second part of stage 7 |

### Rules added by the owner, 2026-12-15

**Paid data.** `paid_journal.py` (the journal and its overlay, which protect an answer between the provider's reply and the commit) **stays until the replacement proves at least the same protection.** The proof is a test of a process that dies between the provider's answer and its commit, run at every point of that window (answer received and not yet written; written and not committed; committed and not yet recorded in the ledger), expecting in every case: **no double payment** (a retry finds the answer, it does not pay again), **no lost answer** (the paid answer is readable after the restart), **no duplicate ledger row**, **no lost reservation** (the reserved budget is either settled or released, never both and never neither). The test uses a temp database and a killed subprocess, never the real data, and the journal is removed only after it passes in both runtimes that can pay (Python today).

**Database snapshots as an app feature (plan item only; nothing is implemented and no existing backup is deleted).** A snapshot is `VACUUM INTO` a new file (a consistent copy of a live WAL database; `cp` is not safe, open question 4), made by the app, file mode 600 in a 700 folder. Retention: **before a schema change or a store cutover keep the last 1; before a Recalculate keep the last 3** (the Recalculate snapshots are a separate group from the schema/cutover one). **An older valid snapshot is never deleted until the new one is created and verified** (opened read-only, `PRAGMA integrity_check` is `ok`, table counts equal the live database at the moment of the copy); a failed snapshot leaves the older ones alone and stops the operation that needed it. **The creation time is measured on the full database** (stage 1) and reported before the snapshot is put in front of a Recalculate, because a snapshot that takes minutes changes what the owner waits for. The existing pre-rescore JSON copies (TD-09) are untouched by this plan.

## 8. Validators, schema versions and migrations (TD-04)

The database turns most of TD-04 into structure: column types, `NOT NULL`, `CHECK` and foreign keys are the declared shape for what the list uses, and `schema_migrations` plus numbered SQL files are the migration layer (the pattern of `job-ops/orchestrator/src/server/db/migrate.ts`, which is a hand-written ordered list, applied once, with a test; deviation: the files are plain SQL shared by Node and Python rather than a TypeScript array). What the schema does not cover is the JSON inside `row_json`, `entry_json`, `facts_json`, `answer_json`:

- **`row_version` per JSON-bearing row** records the shape version of that blob. A change of shape is a code migration step registered next to the SQL one (`migrate_rows(table, from_version, to_version)`), run in chunked transactions; readers accept the current and the previous shape during the window, so there is no big-bang rewrite.
- **Validators** are hand-written functions at the repository boundary (`validateJobRow`, ...): required fields and types, no new dependency (TD-04 leaves a validation dependency open; this plan does not need one). They run on every write in tests and on import, and on write in production for the fields the SQL columns mirror, where a mismatch between a column and its JSON copy is the real risk.
- **The importer's dry run is the "read-only checker" TD-04 asked for first**: per table, the count of rows missing a required field.
- **Downgrade safety:** `connect` refuses to open a database whose highest migration is newer than the code (the class of problem where an older image drops unknown keys on its next save).

## 9. Server as single owner, and the browser as a second master (TD-02)

**The interaction, described, not decided.** After this migration the server's database is the only store of the moved collections, and the Node and Python processes are the only code that touches it. The browser is still a master for the worked ads today: whole-list `saveJobs`, `applied_manually`, `applicationTracking`, notes, tailored assets (TD-02). The database does not change that by itself; it changes what a browser write means:

- Routes that already write per ad (`/api/jobs/state` with `baseEntry`, the application store routes, manual-job sync) keep their contracts and are backed by `job_state`, `applications*` and `manual_jobs`. `baseEntry` is replaced by `rev` in the repository, so the browser's compare-and-set keeps working with the engine enforcing it.
- A **whole-list save** from the browser has no row-level meaning in the database. Importing it as a union (server rows win, nothing deleted: today's rule for `job-state.json`) stays possible; accepting it as a replacement would reintroduce the lost-update problem the migration removes.
- Fields the browser alone holds (notes, `applicationTracking`, outreach, tailored assets) have **no table** in this plan. They need `jobs_owner` / `job_assets` tables as TD-02's own migration, with the privacy rule that these tables are never read by a payload builder.

**Open question for the owner (recommended option in section 11):** does the SQLite migration wait for TD-02, or run first and leave the browser as it is? The plan assumes it runs first: nothing in stages 0 to 5 needs the browser's data, and the per-ad routes already carry what the browser may write.

## 10. Repeating the storage baseline after migration

Use the existing scripts unchanged for the keys that still exist, and extend them in stage 7 for the new engine: `.venv/bin/python scripts/measure_storage_baseline.py > after.json` and the Node side in the container command in the header of `scripts/measure-storage-baseline.js` (`node --expose-gc --max-old-space-size=12000 ...`); raw results go to `docs/redesign/storage-baseline-raw/` beside the 2026-12-15 files; read-only, counts and timings only, the same margin rule (MemAvailable above 6,000 MB). Same conditions as the baseline section 1 (state them again: Node and SQLite versions, data size).

Comparison table to fill, with the baseline's value as the "before": warm list click (0.6 to 1.4 s), cold build or first request after a scoring write (11.2 s), single-row update (2.3 to 4.2 s and 284 MB), Python all-ads read (5.8 s), Node heap and peak RSS after an index build (2.6 GB), scored/history load (parse 1.5 s and 0.7 s), Recalculate storage in and out (3.8 s), plus new keys: database size, WAL size after a run, writer wait time under a concurrent read, and the 5x growth point (baseline 3).

**Pass criteria, proposed here and to be fixed by the owner before the run** (the working rule: a pre-registered criterion that fails is reported as failed, no tuning): warm click at most 0.3 s at 1x; no rebuild after a scoring write; single-row update at most 50 ms; Node peak RSS after the first list at most 1 GB; the 5x data point still under 1 s per click; `verify_sqlite.py` clean. They are the author's proposal, not calibrated.

## 11. Open questions (product decisions), each with a recommendation

1. **Per-store cutover or one switch?** Recommended: per store in the order of section 7, the two small stores first; a single switch would make the failure window the whole system.
2. **Is `discovered_jobs.json` (derived data, 28 MB) kept in the database or dropped?** Recommended: keep it as a table in stage 3 (same behaviour), drop it only after the list parity check passes without it; it is the file the two-file commit exists for.
3. **Does the application store move in this migration (stage 6)?** Recommended: yes, as the last stage, because delete-manual-job and the applied-ads list cross the stores; the owner can end the migration after stage 5 without losing the main gains.
4. **Backups of the database. RESOLVED 2026-12-15 (owner):** snapshots by `VACUUM INTO` as an app feature, last 1 before a schema change or cutover, last 3 before a Recalculate, an older valid snapshot kept until the new one is verified, creation time measured on the full database ("Rules added by the owner" in section 7). Until stage 1 exists the JSON files frozen at cutover are the fallback. This plan deletes no backup.
5. **Node driver. RESOLVED 2026-12-15 (owner):** built-in `node:sqlite` on the Node line of the TD-12 upgrade, behind `scripts/db/driver.js`; `better-sqlite3` is not used (section 5).
6. **Sharing between people** (`SHARED_JOB_DB_PLAN` Q6): Recommended to close it as "each instance has its own database; no shared job database", which matches the owner's direction and keeps personal data on each person's server. A shared anonymous job pool, if wanted, is a separate design.
7. **Sequence with TD-02:** migration first, browser master unchanged, TD-02 later as its own stage (section 9).
8. **Pass criteria of section 10:** owner confirms or changes the thresholds before the post-migration measurement.
9. **Resolved with the rules above (2026-12-15):** portable SQL stays as a rule except that `STRICT` is allowed (section 4); test isolation is enforced by `connect()` in both runtimes (section 4); `paid_journal` stays until proven replaced (section 7); a Recalculate becomes visible at once in one short transaction (section 6, rule 5); rollback needs a verified reverse export first (section 7, step 5); the order of work is the table in section 7.

## 12. Decisions made in this plan on its own (technical)

- One database file in `data/db/` (folder 700, file 600) rather than one file per store: one transaction can span the stores that must agree.
- Ad text and read facts in separate tables; owner state and the pipeline's tables are disjoint (rule 7 in section 6).
- `synchronous = FULL` over `NORMAL` because the ledger and paid answers are money.
- Cutover flag in a small JSON file, not an environment variable (no container recreate).
- The importer and verifier are Python; Node gets repositories, not a second importer.
- The flock stays as run exclusion only.
- 2026-12-15, owner: driver `node:sqlite` behind the adapter, `better-sqlite3` dropped; `STRICT` allowed; mandatory isolation refusal in `connect()`; `paid_journal` kept until a crash test proves the replacement; Recalculate visible at once; rollback only after a verified reverse export; snapshots by `VACUUM INTO` (last 1 / last 3); the order of work in section 7.
- 2026-12-15, own technical choices for these corrections: the stage numbers 0 to 7 are kept and the new order is a separate table (cross-references elsewhere stay valid); `STRICT` raises the SQLite floor to 3.37 and the image's Python SQLite must be checked against it before the first `STRICT` table; the Recalculate single transaction is measured before it is accepted (rule 5), not assumed short.

## 13. Not verified here

Written without network and with nothing installed, so: the Node documentation claims about `node:sqlite` were from memory (the owner's 2026-12-15 statement of Stability 1.2 and the smoke run on Node 22.23.5 replace part of that; the final Node line is verified only when the image is pulled and `scripts/smoke-node-sqlite.js` is run on it); the SQLite version inside the image was not read (Debian bookworm's library is 3.40.x as far as I know); the sizes of the cache and application stores were not measured; the `jobs` column list is a first cut; the stage sizes are estimates.

## 14. Stage 0 built (2026-12-15)

Nothing is cut over: no store, route or pipeline step imports these modules, `data/db/` and `holojob.db` do not exist, no flag was added.

**What exists, and where**

| Part | Node | Python |
|---|---|---|
| Driver | `scripts/db/driver.js` (the only file importing `node:sqlite`; `BusyError`; a test greps for any other importer) | stdlib `sqlite3`, used in `python/storage/connect.py` only |
| `connect()` | `scripts/db/connect.js` | `python/storage/connect.py` |
| Isolation refusal | `scripts/db/isolation.js` | `python/storage/isolation.py` |
| `tx` (`BEGIN IMMEDIATE`, read snapshot) | `scripts/db/tx.js` | `python/storage/tx.py` |
| Migration runner | `scripts/db/migrate.js` | `python/storage/migrate.py` |
| Row revision (`rev`) check | `scripts/db/rev.js` | `python/storage/rev.py` |
| Snapshots (`VACUUM INTO`) | not built (see decisions) | `python/storage/snapshot.py` |
| Shared schema | `db/migrations/0001_schema.sql` (every table of section 3 except stage 6; all `STRICT`); the Dockerfile copies `db/` into the runtime image | same files |
| Measurement | | `scripts/measure_snapshot_time.py` (synthetic database in a temp folder) |
| Tests | `tests/js/db/` (22 tests, 5 files) | `tests/python/test_storage_connect.py`, `test_storage_snapshot.py` (20 tests) |

`connect(file, options)` does, in order: refuse the real data folder when isolation is active; create the folder 700 and an empty file 600 (an existing file keeps its mode); open; `busy_timeout = 30000` first, then `journal_mode = WAL`, `foreign_keys = ON`, `synchronous = FULL`; refuse SQLite older than 3.37; refuse a database whose recorded migrations the code does not have (`SchemaTooNew`) or whose applied file was edited (checksum); apply pending migrations in one write transaction. Options: `readOnly` (no create, no WAL pragma, no migrate), `migrate: false`, `busyTimeoutMs`, `migrationsDir`. The Python connection is in autocommit mode (`isolation_level=None`): transactions are only the explicit ones of `tx`.

**Finding: SQLite versions, `STRICT` is portable (needs 3.37).** Python in the runtime image: `python:3.12-slim-bookworm` and the built `localhost/holojob:latest` both report Python 3.12.16 with **SQLite 3.40.1**; the host `.venv` is Python 3.12.15 with SQLite 3.53.1; Node 26.15.0 bundles SQLite 3.54.1; the Python 3.11.2 of the `node:26-bookworm` test image has 3.40.1. All are above 3.37, so `STRICT` stays and no portable form was needed. `connect` still checks the floor in both runtimes. The image's 3.40.1 is the oldest: a feature newer than 3.40 in any `.sql` file or repository would break the Python side first (the cross-runtime tests run Node's 3.54.1 against Python's 3.40.1 on one file, which is the real situation).

**Finding: no ExperimentalWarning on Node 26.15.0** (`import 'node:sqlite'` and a full Vitest run print none). Nothing filters warnings; if a Node line starts printing one, it stays visible.

**Corrections to the plan found while building**

1. **The isolation check must not look at the real folder on disk.** The test guard (`realDataGuard.js`) refuses every fs call on it, including `realpath`, so a `realpath` of the real root inside `connect()` failed the test. Both runtimes now compare the path by name first (lexical, `..` and relative forms resolved by name), then with the symlinks of the candidate's existing part followed; the real roots are the repo's `data/`, `/srv/holojob/data` and `HOLOJOB_REAL_DATA_DIRS`, with the symlinks of their parent followed. Limit: a real data folder that is itself a symlink is recognised by its own name, not by its target (here it is a plain folder). The whole data folder is refused, not only `data/db`. The tests prove the genuine paths (repo `data/db`, `/srv/holojob/data/db`, relative, `..`) are refused without touching them, and use a "pretend real" folder (`HOLOJOB_REAL_DATA_DIRS`) for the symlink case and the "nothing was created" check.
2. **Isolation switch.** Active when `VITEST`, `PYTEST_CURRENT_TEST` or `HOLOJOB_DB_ISOLATION=1` is set, or `HOLOJOB_DATA_DIR` names a folder that is not itself a real one (production pointing at its own folder is not "a test"). The plan named "`VITEST` or the test data folder variable"; the added `HOLOJOB_DB_ISOLATION=1` is for scripts and subprocesses (the cross-runtime tests set it for the Python child).
3. **`tx` retries only the taking of the lock**, never the callback: after the busy timeout a `BEGIN IMMEDIATE` is tried 3 times in all, then `BusyError`; the callback runs once per successful `BEGIN`, so a retry cannot repeat a side effect. The callback must be synchronous and a transaction cannot be nested (both refused).
4. **Python's migration runner splits the SQL into statements** (`sqlite3.complete_statement`) instead of `executescript`, because `executescript` commits first and would break the one-transaction rule.
5. **`schema_migrations` is created by the runner**, not by `0001`, so it exists before the first file is looked up; it is `STRICT` too.
6. **`jobs` column list is still the first cut of section 3.** Stage 0 said to fix it from the list modules; it was not done here (the task named "the full schema from the plan"). It is free to change until the first migration is applied to a real database; after that a column is a new migration. To be fixed at the start of stage 4a.

**Snapshots** (`python/storage/snapshot.py`): groups `cutover` (keep 1) and `recalculate` (keep 3), kept separately, names `<group>-<UTC timestamp to the microsecond>.db`, mode 600 in a 700 folder. Order: `VACUUM INTO` a `.partial` file, chmod 600, verify (opened read-only, `integrity_check` is `ok`, `foreign_key_check` empty, row counts of every table equal the live counts), rename into place, and only then the retention. A failed or unverifiable copy removes its own partial file, leaves every older snapshot alone and raises `SnapshotFailed`. `VACUUM INTO` cannot run inside a transaction, so the live counts are read before and after; if they differ (a writer committed meanwhile) the copy is retried, three times in all, and then refused rather than compared with a number it cannot equal. An older snapshot that does not verify is not counted and not deleted; it is returned in `unverified_left` for the caller to show. Nothing calls it yet; the schema-change snapshot is the caller's to take (the runner does not know the snapshot folder).

**Snapshot creation time** (synthetic database from `scripts/measure_snapshot_time.py`, generated in a temp folder from random text, never from real data; run 2026-12-15 on this host, warm page cache): 19,500 jobs with text and facts, 20,700 history, 4,055 discovered (the baseline's row counts and bytes per row), plus **estimated** 2,000 filtered, 3,000 job states, 20,000 ledger rows, 40,000 paid answers, 500 runs (those counts were never measured). Database **635 MB** (WAL checkpointed). `VACUUM INTO` alone **0.5 s**; a whole snapshot (copy, verification, retention, which also checks each older snapshot) **0.9 to 1.0 s**, including the fourth `recalculate` snapshot that checked three older ones. Not measured: a cold page cache, and the 5x point (`--scale 5`); the disk-bound time of a real snapshot can be longer than these warm-cache numbers.

**Decisions made on its own** (technical, no product rule): the migrations live in `db/migrations/` as in section 4 and the Dockerfile gets `COPY db ./db` (the owner builds the image); snapshots are Python only, because the callers that need them (Recalculate, importer, cutover) are Python, so the retention logic has one implementation; `connect` runs pending migrations by default for a writable connection (`migrate: false` to opt out), as section 4 says the first runtime to start applies them; repositories do not exist yet, only the primitives (`tx`, `updateWithRev` / `update_with_rev`); the portable-SQL check covers the migration files (forbidden constructs, every table `STRICT`) because no repository exists to grep yet.

## 15. Stage 1 built (2026-12-15)

Nothing is cut over and nothing was run on real data: the tools were tested on synthetic data in temp folders only. The owner runs the dry run.

**What exists.** `python/storage/porting.py` (one description per store: read the file, insert rows, compose the file back from rows, the units that are compared) and `porting_cli.py`; thin scripts `scripts/import_to_sqlite.py`, `scripts/verify_sqlite.py`, `scripts/export_from_sqlite.py`, `scripts/migrate_sqlite.py`; tests `tests/python/test_storage_porting.py`.

| Store (file) | Tables | Notes |
|---|---|---|
| `scored_jobs.json` | `jobs`, `job_text`, `job_facts` | `description` (a string) goes to `job_text`, `llmFacts` (an object) to `job_facts`, the rest of the row to `row_json`; a null description or an odd-shaped `llmFacts` stays in the row, so nothing is lost or invented. The typed `jobs` columns are best-effort copies and are **not** compared (their final set is fixed at stage 4a, note 6 above). |
| `discovered_jobs.json`, `manual_jobs.json` | `discovered_jobs`, `manual_jobs` | whole row as JSON |
| `job_history.json` | `job_history`, `history_meta` | every top-level key except `jobs` goes to `history_meta` |
| `filtered_ads.json` | `filtered_ads` | |
| `job-state.json` | `job_state` | an entry that is not exactly `{jobId, status new\|saved\|rejected, statusAt, keep bool}` is a problem and refuses the import (nothing to store it in) |
| `ai/usage-ledger.jsonl` | `ai_ledger` | id = line number among non-blank lines; `cost_usd` = `cost` or 0; a `result` row takes feature, provider, model and class from its `call` row; a malformed line refuses the import |
| `analytics/runs/*.json` | `runs` | `run_id` is the file stem (it carries the start time and the run id, and gives the file name back); the `.events.jsonl` files stay files |

**Own decisions** (not in plan section 3): migration `0002_store_docs` adds `store_docs (store, key, value_json)` for the parts of a file that are not rows (`meta` of scored and discovered jobs, `version` and `appliedRuns` of the filtered ads, `deleted` of the manual jobs, `version` and `updatedAt` of the job state), so a file can be rebuilt exactly. Row order is the rowid (insertion) order and is verified. `holojob.db.new` is the importer's target and is never overwritten.

**Verification** (`verify_sqlite.py`, and the same check run on an export): per store the row count, the sha256 of the canonical JSON of every rebuilt row against the source (ids of rows that differ, are missing or are extra; never values), the order of ids, the non-row parts, a table checksum over the sorted `id, row hash` lines of each side, the exact `fsum` of the ledger cost, `PRAGMA integrity_check` and `foreign_key_check`. A store whose file is absent must have no rows. **Export** (`export_from_sqlite.py`) writes `<file>.from-db` next to each original (the runs into `runs.from-db/`), mode 600, never over a file, then reads each back with the store's own reader and compares with the database. Key order inside a row is not preserved (`description` and `llmFacts` come back last); the comparison is canonical.

**Not done here, by the plan's own order.** `paid_answers` (stage 5; the dry run only counts the files of `data/cache/` with their bytes and entry counts), the "same list" comparison through the Node list (needs the Node list to read the database, stage 4a), the last pipeline run and Re-scrape records outside `analytics/runs/` (their location is not in the plan: open), applications (stage 6). Whole stores are held in memory (the scored file is 284 MB): not measured on real data; the dry run is the first measurement.

**Single migration owner (owner decision 2026-12-15, replaces "the first runtime to start applies them" in section 4 and note 4 of section 14).** Node never migrates a database that already holds tables: `scripts/db/connect.js` throws `SchemaOutOfDate` before any write, leaving the file unchanged (a read-only open still works). A brand-new empty database is created and migrated by either runtime with no snapshot. Python (`python/storage/connect.py`) migrates an existing database only after a `cutover` snapshot that was made and verified (`snapshot.py`); if it cannot be made or does not verify, `MigrationBlocked` is raised and nothing is migrated (fail closed). The command is `scripts/migrate_sqlite.py`. A snapshot is verified as a plain copy (`verify_snapshot` no longer goes through `connect`, so it does not apply the schema checks to a copy). Tests: `tests/js/db/connect.test.js`, `tests/python/test_storage_connect.py`.

**Stage 1 validated on the real data (owner run, 2026-12-15, `HOLOJOB_DATA_DIR=/srv/holojob/data`; counts and hashes only).** Import `--confirm`, verify and export all passed. Rows, JSON = database, every row equal, none differing, missing or extra, order and non-row parts equal: scored 19,503; discovered 4,055; manual 5; history 20,731; filtered 13,873; job_state 13; ledger 46,804; runs 59. Table checksums equal on both sides for all eight. Ledger `cost_usd` sum 43.121985 on both sides. `integrity_check` ok, `foreign_key_check` empty, the reverse export of all eight was written and read back equal. Dry run: parse 4.05 s, peak RSS 843 MB (the confirm, verify and export timings and memory were not captured; the commands now print their own wall time and peak RSS). Left in the real `data/`: `data/db/holojob.db.new` and eight `*.from-db` files (jobs, `ai/usage-ledger.jsonl.from-db`, `analytics/runs.from-db`), about 0.5 GB; they are not deleted by any code, deletion is the owner's.

**`holojob.db.new` is a point-in-time copy.** It stops matching the files the moment any pipeline run or owner action changes them. It is never reused: at the cutover of a store the store is **re-imported and re-verified under the pipeline run lock** (section 7, step 4), and only that fresh result counts.

**Vacuous pass found and fixed.** A first run without `HOLOJOB_DATA_DIR` read the worktree's own empty `data/` and the verifier answered `ok: True` on 0 rows. Now: every command prints the resolved data dir; the verifier **fails** when a selected store's file is absent (unless `--allow-missing STORE` names it, and then its tables must be empty) and when no selected store has a file at all (`problem: no store file was found`); the importer refuses `--confirm` when no store file exists; the exporter fails when the database holds no rows. Every command also prints its wall time and peak RSS.

## 16. Stage 2 built (2026-12-15): `job_state` and `ai_ledger` behind a flag

Built and tested on temp folders; **nothing is cut over**: with no `data/config/storage.json` both stores stay JSON and every code path is the old one.

**The flag.** `data/config/storage.json` = `{"job_state": "json"|"sqlite", "ai_ledger": "json"|"sqlite"}` (plan 7.4c; `python/storage/storage_config.py`, `scripts/db/storage.js`). A missing file or key is `json`. An unreadable file or an unknown value **fails** (never a silent fall back to json, which would split the truth). A flag that says `sqlite` with no database, or a database whose schema is older than the code, fails closed too (`StorageNotReady`: the gate makes no call, the store answers an error). Node never migrates; `scripts/migrate_sqlite.py` does.

**Ledger (Python, `python/llm/ai_gate.py`).** Node reaches the ledger only through the gate CLI, so one change covers both. In `sqlite` mode `reserve`, `finish`, `record_refused` and `record_cache_hit` run inside one `BEGIN IMMEDIATE` transaction (`_ledger_locked`), so check-and-record stays one atomic step across processes **without `.ledger.lock`**; the flock stays for `settings.json` and the pricing overrides, which stay files. Rows are the same JSON (`row_json`), with typed copies (`at`, `feature`, `provider`, `model`, `class`, `cost_usd`, tokens, `outcome`; a result row takes feature and class from its call row); the id is the line number. Reads (`read_ledger`, totals, recent calls) return the same rows in the same order, so totals and the budget decisions are identical (test: same rows, same totals and recent calls from both stores). **Not changed:** the whole ledger is still read for each decision (46,804 rows today, as before); reading only the current month by the `at` index is possible but means trusting the timestamp format of every old row, so it is left for a measured decision. The owner scripts `ledger-spend.py`, `ledger-output-p90.py` and `ats_pilot_jobops.py` read the master ledger through `storage/ledger_repo.lines()`.

**Job state (Node, `scripts/job-state-store.js`).** Same routes, same answers, same document shape. In `sqlite` mode every write is one `BEGIN IMMEDIATE` transaction (read, `baseEntry` check, upsert), so the process-local lock is not used and two processes cannot lose each other's write (test: three processes, 120 writes, 120 rows). `sha256` is the hash of the canonical document instead of the bytes of a file (it is only a version for display and for the import preview). The doc parts that are not rows (`version`, `updatedAt`) are in `store_docs`. The browser-import backup writes the current document as JSON into its backup folder, as before. The Jobs list cache is named by `stateStamp(root)` (file size and time, or the table's last write and row count) instead of the file's stamp. `source_analytics.py` reads through `storage/job_state_repo.py`. **Left on the file, by decision:** the one-off measurement scripts (`measure_package2.py`, `measure_package3.py`, `measure_list_cleanup.py`, `measure_fit_p3.py`, `measure-list-cleanup-order.js`) read `job-state.json` directly; after the cutover they see the frozen file, which is not a product path.

**The cutover command** (`scripts/store_cutover.py`, owner-run; `python/storage/cutover.py`): `cutover STORE --confirm`: pipeline run lock taken (a run in progress refuses); the source file fingerprinted; the live database created (a brand-new one needs no snapshot) or, if it exists, a verified `cutover` snapshot taken first; in **one transaction** the store's tables are emptied, imported afresh from the JSON and verified (a failed verification rolls back, nothing changes); the flag is set; the fingerprint is taken again and if a writer changed the source meanwhile the flag is put back and the command fails; the master is verified again. **Refused when the store is already master** (a second cutover would replace live data with the frozen file). A missing source file refuses unless `--allow-missing` (a store that is really empty). `rollback-check STORE` writes `<file>.from-db` from the database and verifies it; `flag STORE json|sqlite --confirm` sets the bare flag. The server must be stopped for the cutover (a request in flight is not protected by the lock); the command says so and cannot check it.

**Edge cases decided (repo rules, no product rule changed):** ledger cost `null` counts as 0 in `cost_usd` (the row keeps `null`); a refused or cache-hit call is its own row as before; a result row without its call row (not seen in real data) gets empty feature and class columns.

**Open decision (the plan leaves it undefined):** rollback step 5 writes `*.json.from-db` "next to the old ones, never over them", then flips the flag back, but the JSON readers read the original name, which holds the frozen pre-cutover state. What the readers must find after a rollback (move the old file aside and the verified export into its place, or point the readers at another name) is not decided; `rollback-check` therefore flips and moves nothing. Proposal: move the old file to `<name>.pre-cutover`, rename the verified export to `<name>`, flip the flag, all by one command with `--confirm`. Needs the owner's yes before it is built.

## 17. Database files are never tracked (2026-12-15)

A database, its `-wal` and `-shm` files, an importer's `.db.new*`, a `*.from-db` export and a `*.pre-cutover` copy are never committed: `.gitignore` holds `data/db/`, `*.db`, `*.db-wal`, `*.db-shm`, `*.db.new*`, `*.from-db`, `*.pre-cutover`. Incident: a `git add -A` in the worktree committed an empty, schema-only `holojob.db.new` (135 KB, no rows, from a run without `HOLOJOB_DATA_DIR`) and the owner's two untracked analysis files; they were untracked again in the next commit and the blobs stay in the unpushed history (no personal data in them). Commit by explicit paths, never `git add -A`, in a checkout that has a `data/` folder.

**Stage 2 cut over on the real data (owner run, 2026-12-15; counts only).** `job_state`: 14 rows, checksum `8bfe795c329a3b7b789d7985fbd715c1d59f503e34a2fa746c1e4c25159b3eb2`, no snapshot (the live database did not exist yet), flag `sqlite`, 0.02 s, peak RSS 21 MB. `ai_ledger`: 46,804 rows, checksum `79f6793da67b69b773f29b6a54f052a34507defe49fefcf7705998483eaa8272` (equal to the stage 1 import checksum), snapshot `cutover-20261215T202512763625Z.db`, flag `sqlite`, 4.67 s, peak RSS 392 MB. `rollback-check job_state`: `job-state.json.from-db` written and verified, 14 = 14, `integrity_check` ok, no foreign key violations. Merged, built and started: the server runs the new code with both stores on sqlite. **Still to confirm by the owner in the app:** a status change lands in SQLite (the checksum of a second `rollback-check` changes). The JSON files of both stores are frozen at the cutover.

## 18. Stage 3, shadow mode built (2026-12-15)

Built and tested on temp data; **nothing is switched on** (no flag is set, no database table of these stores is filled) until the owner sets the flags. Full gate run at the end of this phase on `list-cleanup`: pytest 6988 passed, 2 skipped, 3 xfailed (`-m "not network"`); Vitest 3730 passed, 23 skipped (270 files); JS lint clean; production build ok.

**Scope, and why it stops at shadow.** Section 7 step 3 puts a shadow period (JSON master, database refreshed after each run) before the cutover of the large stores, and stage 3 says "shadow mode first". That is what is built. The master cutover of the job files is **not** built: it means rewriting `view_guard` (ledger generation, derived view, `.view.lock`), the importer and staging commit and about 40 readers of `job_history.json`, `discovered_jobs.json` and `filtered_ads.json` into one transaction, and it should be designed from what the shadow period shows on the real data. It follows the owner's go after the shadow period; nothing here pre-empts it.

**Flags** (`data/config/storage.json`, same file as stage 2): `job_history`, `discovered_jobs`, `filtered_ads`, `runs` take `json` (default) or `shadow`; `sqlite` is refused for them (there is no master cutover yet). `store_cutover.py flag STORE shadow --confirm` sets one; `json` turns it off.

**Refresh** (`python/storage/shadow.py`): per enabled store, when the source's fingerprint (inode, size and mtime of the file, of every run record for `runs`; no content read) differs from the one recorded at the last refresh, the store's tables are emptied and imported afresh from the JSON **in one transaction** that also records the new fingerprint. A source that does not fit (unreadable, duplicate ids) is reported as failed and leaves the old shadow in place; one that moves while it is read is recorded stale. Whole-store replacement, not row-level deltas (own decision: the parse of the source dominates the cost and a delta would need the same parse). **When:** at the release of the outermost pipeline lock (`pipeline_lock.Lock.release`, so after every run, Re-scrape, scoring, a manual add and the owner's tools, whichever process held it; a lock handed down to a step does not refresh, so a run refreshes once), which costs one `stat` of a small file when no flag is shadow, never raises and never blocks a run's end beyond the refresh itself; and by hand: `scripts/shadow_refresh.py` (takes the pipeline lock, prints counts, seconds, peak RSS and the data dir). A refresh error is stored as `shadow.lastError` (an error class only).

**Reads.** `shadow.read_if_fresh(data_dir, flag)` returns the store's document from the database only when the flag is `shadow` and the recorded fingerprint equals the file's now; in every other case, and on any trouble at all, it returns None and the caller reads the file as before, so a stale or failed shadow costs time and never correctness. One reader uses it: `all_ads.py` (the list of all ads, history and filtered ads); a test checks the answer is identical with and without the shadow and that the shadow was the source. **Not claimed:** a speedup. The shadow returns the same documents, so it parses the same JSON text; the 5.8 s of that read goes down only when the read pulls typed columns instead of whole entries. **Open decision for the master stage:** split the ad text (`job.description`, most of the 172 MB) out of `job_history.entry_json` into its own table, as `job_text` does for scored jobs, so the all-ads read skips it; `copyGroup` (`dedupe_jobs.posting_key`) must first be checked for whether it needs the text. The Node readers of `runs` (`run-history.js`) and the readers of `discovered_jobs` keep reading the files.

**Verification of the shadow** is the stage 1 verifier on the live database: `verify_sqlite.py --db data/db/holojob.db --store history --store discovered --store filtered --store runs` (the stage 2 stores are master there and are verified by `rollback-check`, not against their frozen files).

**For the shadow period.** `holojob.db` also carries the stage 2 master tables; the refresh touches only the shadow tables and `store_docs` rows named `shadow`, `history`, `discovered`, `filtered`; a snapshot (`cutover` group) is taken only by a cutover or a migration, not by a refresh.

**Shadow period on the real data (owner run, 2026-12-15; counts only).** First fill: history 2.33 s, discovered 0.4 s, filtered 0.2 s, runs 0.02 s, total 2.98 s, peak RSS 497 MB; verify ok with checksums equal to the stage 1 import (verify itself about 6 s, peak 761 MB). A verify taken mid-run showed runs 60 against 59, as designed (the refresh happens when the outermost pipeline lock is released). After the owner's Recalculate: verify ok, runs 60 = 60, checksum `bf2094c319258b6304e9eddef6eca5683109b23ca6bf8643bee42b9f3354f902` on both sides, `integrity_check` ok, no foreign key violations; history, discovered and filtered were unchanged by the Recalculate (same checksums), so their follow-after-run is **not yet exercised**: the owner verifies it after the next normal discovery or Re-scrape run.

**End-of-run refresh of that Recalculate** (from the run record and the file times, names and times only): run `09683040357d`, trigger manual, step `scoring` ok, `run_start` 20:40:42.159 UTC, `run_end` 20:46:05.353 UTC, status ok, no error in the record. The refresh printed nothing (it only stored an error class on failure), so there was no log line to read; the last write to `holojob.db-wal` is 23 ms after `run_end`, so the refresh, which had one run record to copy and three stores to find unchanged, finished within about 23 ms of the end of the run. To make this visible without file times, the refresh now stores `shadow.lastRefresh` (when, total seconds, per store the result, rows and seconds) in `store_docs` whenever it changed something.

## 19. Stage 3, the ad-text split (built, in shadow) and the master cutover (inventory and decisions; the cutover itself is built in section 20) (2026-12-15)

**What `copyGroup` needs (checked in the code).** `all_ads.py` builds `copyGroup` from `dedupe_jobs.posting_key(job)`: title, company and a hash of the normalised ad text (`None` when the text is too short to confirm anything). `job_derived.repost_counts`, `stale_rule` and `classify` do not read the text. So the all-ads read needs the **key**, not the text.

**Built (shadow mode, migration `0003_history_text`).** The text of `job.description` moves out of `job_history.entry_json` into `history_text` (`job_id`, `description`, `text_hash`); `job_history.posting_key` stores `dedupe_jobs.posting_key` of the entry's ad, computed when the row is written (the one definition, loaded by file path). `compose` rebuilds the whole entry (text back in), so the verifier and every reader of the whole document see the same bytes as before; `compose_slim` (used by `all_ads.py` through `shadow.read_if_fresh(..., slim=True)`) returns the entries without text and with `job._postingKey`. A description that is not a string stays in the entry (nothing invented). The recorded shadow fingerprint now carries a layout number (`FORMAT = 2`), so the first refresh after the migration rebuilds every shadow store once. Tests: the split and rebuild round trip through the stage 1 verifier; the slim read has no text and the same key as `posting_key` of the source; the all-ads answer is identical with and without the shadow. **Measured on synthetic data only** (5,000 entries, 36 MB, 7 KB of text each): parse of the file 0.096 s, whole-document read from the shadow 0.038 s, slim read 0.023 s. The real 5.8 s of the all-ads read is not explained by the parse alone; it is measured on the real data by the owner, not claimed here.

**Deploy order matters (migration 0003).** An old server that meets schema 3 refuses it (`SchemaTooNew`), and a new Node refuses schema 2 (`SchemaOutOfDate`; Node never migrates). So: stop the server, merge and build, run `scripts/migrate_sqlite.py` (it takes a verified `cutover` snapshot first), start the server, run `shadow_refresh.py`.

**The master cutover of job_history, discovered_jobs, filtered_ads and runs is not built: it hits three things the plan leaves open (rule 6, stop e).** Inventory of what it changes:

| Seam | What touches it |
|---|---|
| `job_history.load(path)` and `save(path, ledger)` | about 25 modules (importer, enrich_jobs, run_scoring, expiry_check, run_discovery, rescore_kept, kept_ads, engine_missing, jobops_fit, same_posting, backlog_rows, employer_refresh, extract_ledger_ads, infostud_repair, older_key_retention, deferred_fetch, joberty and stapply providers, owner scripts): one switch inside these two functions (the data folder is the ledger path's grandparent) covers them |
| Direct readers of the file | `importer._load_json`, `job_derived`, `signal_log`, `lifecycle_report`, `run_rescrape`, `source_analytics`, `filtered_ads`, `coverage_check`, `older_key_retention`; Node: `application-store.js` (ledger path), `export-application-job-ids.js` (hashes the file's bytes), `check-view-recovery.js` |
| The generation handshake | `view_guard.py` and its Node mirror `view-guard.js` (and `tests/fixtures/view-generation.json`) peek at the first bytes of the ledger and the view; in master mode the ledger's generation is a `history_meta` row |
| Backups | `backup-handler.js` (export and restore of `data/jobs/`), `competency_backup.py`, the auto-backup rules copy `job_history.json` and `discovered_jobs.json`; once the file is frozen they would back up a stale copy |
| Run records | `run_log.py` writes the record, the events file and `.commit-in-progress.json` into one folder; `run-history.js` lists that folder |

**Decisions needed from the owner (each with a recommendation):**
1. **`discovered_jobs.json` stays a derived file.** About 35 modules take it as `--jobs FILE` between pipeline steps; making the table the master would rewrite the step interfaces. Recommended: the ledger (`job_history`) is the master in the database, `discovered_jobs.json` stays the derived view written after the ledger commit, and the existing generation handshake keeps them together (its recovery already exists); the `discovered_jobs` table stays a shadow copy or is dropped later (plan question 2). The two-file commit then stays a handshake, not one transaction: say if one transaction is required, it means the view moves into the database and the steps read it from there.
2. **Backups once a store is master** (the owner's backups topic). Options: (a) the export and the auto backups take a JSON export of the master stores (`export_from_sqlite`, verified) in place of the frozen file; (b) they take a database snapshot (`VACUUM INTO`); (c) both. Recommended: (c), and a restore of a snapshot is its own command, never a silent file copy.
3. **`runs` stays files.** The records are small, written once, and the events and the commit marker are files anyway; the Activity screen lists the folder. Recommended: runs remain files (shadow only), and the `runs` table is not made master.
4. **Order of the master cutovers**, each its own package with its own cutover command and rollback: `filtered_ads` first (three code paths, 8 MB), then `job_history` (the large one), each after its shadow has followed a real run.

Until 1 to 3 are answered nothing here is built; `store_cutover.py` refuses `sqlite` for these four stores (`storage_config.allowed`).

## 20. Stage 3, the master cutover of filtered_ads and job_history (built on temp data, not run on the real data) (2026-12-15)

**Owner decisions of 2026-12-15 that shape it (closed as technical, the owner may veto).** (1) `discovered_jobs.json` stays a derived file: the database is the master, the generation handshake between the pipeline steps stays; a test shows the file is rebuilt from the database. (2) The regular backup is the database snapshot (before schema changes and before a Recalculate); a verified JSON export is for rollback and on demand, with a separate restore command that verifies. (3) `runs` stays files; its database copy is shadow only. Source named in each case: owner decision; for the one-store-per-package order and the derived index, the plan and `career-ops` (files plus a derived index).

**Flag values.** `filtered_ads` and `job_history` take `json | shadow | sqlite`; `discovered_jobs` and `runs` take `json | shadow` (Python `storage_config.allowed`, Node `scripts/db/storage.js`, one cross-runtime test). A bare `store_cutover.py flag STORE sqlite` is refused: only `cutover` (re-import, verify, flip) makes a store master.

**One access point.** `python/storage/master.py` (`read`, `write`, `ledger_dir`, `ledger_state`, `ledger_sha`, `read_ledger_raw`) and Node `scripts/master-store.js`. A master read is one read transaction; a master write replaces the whole store in one write transaction and bumps `store_docs master/<flag>.revision` in it. Nothing falls back to the frozen file: a missing or old database raises `StorageNotReady`, a bad `storage.json` raises `StorageConfigError`. The history applies only to the canonical `<data>/jobs/job_history.json` (a `--ledger` override or a temp ledger is a plain file).

**filtered_ads.** `filtered_ads.load` and `save` switch; `save` writes nothing and bumps nothing when the database already holds the document. `all_ads.py` reads the master (a database trouble is exit 3, never the file); `coverage_check.py` and `role-tier-dryrun.py` read it too.

**job_history.** `job_history.load` and `save` switch (an unreadable database RAISES instead of the file's "set aside and start empty"); `view_guard` takes the generation from `history_meta` and commits the ledger as one database transaction before it writes the view file (the ledger stays the commit point, a stop between the two leaves a view one generation behind, which `ensure` rebuilds from the database); `staging` keeps "the ledger before the run" from the database; the Node view check, the history route, the application store, the id export and `check-view-recovery.js` read the database; older-key retention uses `db:<revision>` as the ledger's checksum. Ten Python and four Node direct readers were routed; `tests/python/test_storage_master_readers.py` fails on any new direct open of either frozen file outside a listed owner. Measured on synthetic data (20,000 entries, 1.5 KB of text each): a whole-ledger save (compare, clear, insert) 1.6 s, a whole read 0.14 s; the JSON mode's own write of the same ledger is of the same order, so no diff-based write was built (a possible later change, not needed now).

**Cutover and rollback.** `store_cutover.py cutover STORE --confirm` (pipeline lock; fingerprint of the source; a verified `cutover` snapshot of an existing database; in one transaction the store is emptied, imported afresh from the file and verified; shadow fingerprint removed; revision bumped; flag; fingerprint checked again; verified again). The shadow copy is never reused. `rollback-check STORE` writes `<file>.rollback-check` (not the stage 1 `.from-db` files, which are the owner's) and verifies it against the database; `rollback STORE --confirm` repeats that under the lock, moves the frozen file to `<file>.pre-cutover` (refused if that exists), renames the verified export into place and sets the flag to `json` LAST (a stop before the flag leaves the database master and a repeat finishes). This also settles the stage 2 open decision (what the JSON readers find after a rollback) for all four master stores.

**Backups.** A shadow refresh refuses a store whose flag is `sqlite`. The full-state export carries a JSON export of each master store under the file's name and lists them in `masterStores`; a restore never writes them over the frozen file (they are reported as refused: restore a database snapshot). `competency_backup.py` refuses to back up or restore the ledger while it is master. A Recalculate takes a verified `recalculate` snapshot first while any store is master (last 3 kept; a snapshot that cannot be made stops the Recalculate and the list stays untouched). `scripts/restore_snapshot.py SNAPSHOT --confirm` verifies the snapshot (opens read-only, `integrity_check`, no foreign key violations, a schema this code knows), copies it beside the live database and verifies the copy, moves the live database to `holojob.db.pre-restore-<UTC>` and renames the copy into place.

**Edge cases decided (rule 6).** A cutover of a store whose file is absent is refused unless `--allow-missing`. A history entry whose `job.description` is not a string keeps it in the entry. A frozen `*.pre-cutover` file is never overwritten. `calibration/stage_a.py` and the one-off `scripts/measure_*` scripts still read the frozen files by name (documented; they are owner evaluation tools, not the app). The two-file commit stays a handshake, not one transaction (owner decision 1).

**Not run on the real data.** The cutover waits for the owner to confirm that history, discovered and filtered follow a real discovery or Re-scrape run in shadow mode.

## 21. Stage 4a, the scored and manual jobs in shadow, and what a real gain needs (built, not run on the real data) (2026-12-15)

**Built (shadow only).** The flags `scored_jobs` and `manual_jobs` take `json | shadow` (Python `storage_config`, Node `scripts/db/storage.js`, same lock-release refresh as the other shadow stores). The existing stage 1 porting layer already splits a scored row into `jobs` (row without text and facts), `job_text` and `job_facts` and rebuilds it exactly; the test fills the shadow with the real refresh, verifies it with the stage 1 verifier, checks that an unchanged file is not refilled and that a changed file is not served. A store with no file yet is remembered as absent and is not refilled at every run (a fix that applies to every shadow store).

**Measured, and not built because it gives nothing.** A Node reader that serves `scored_jobs.json` from the shadow while it matches the file (same fingerprint, same document) was built and measured on synthetic data (19,500 rows, 127 MB, 5 KB of text and 12 requirements per row): parsing the file 320 to 350 ms, composing the same document from the tables 250 to 340 ms. **Serving the same document from SQL is no faster than parsing the file**, so the reader was removed again rather than wired in. The plan's 4a gain ("memory down by the ad text, parse time gone") needs a different shape, which is a design and not a change of storage:

- `job-list.js` keeps every scored row, ad text and facts included, in memory (`stored`, used by the one-row route `GET /api/jobs/list/row`, which opens the full row of one ad). The saving is to keep rows without `description` and `llmFacts` in the list index and read the one row's text and facts from the database on demand. That changes what a list response may contain and which filters read text, so it needs an audit of every consumer of `stored` first.
- It only pays off once the rows come from the database without the file parse, which means the scored store is master (a Recalculate becomes one transaction, plan section 6 rule 5; the measured length of that transaction is the open number) or the shadow is trusted, which it cannot be while the file can change under it.

**Decision for the owner (product-neutral, order of work).** 4a proper is the master cutover of `scored_jobs` and `manual_jobs` together with the slim index and the on-demand row; 4b (filters, sort, counts as queries) follows stages 5 and 6 as the plan says. Neither is started: they change what the list holds in memory and how a Recalculate commits, and each needs its own cutover command, rollback and owner run, as the two stores of this package did. Recommended next package: the slim index and on-demand row first (reads only, behind the shadow, so no cutover), measured against the real list build before anything is made master.

## 22. The WAL-reset bug and the Node responsiveness test (built, 2026-12-15)

Owner decisions A and B of 2026-12-15 (source: sqlite.org/wal.html). **The bug:** SQLite 3.7.0 to 3.51.2 in WAL mode with two or more connections (threads or processes) writing or checkpointing at the same instant can reset the WAL wrongly. Fixed in 3.51.3 and in the backports 3.50.7 and 3.44.6. This app has several writers on one WAL database (the Node server, the Python pipeline, scripts), so the library under each has to be a fixed one.

**What the image really uses (asked of the local image `localhost/holojob`, no pull):** Python 3.12's `_sqlite3` links the system `/lib/x86_64-linux-gnu/libsqlite3.so.0` (Debian bookworm, **3.40.1: affected**). Node 26.15 uses its own bundled SQLite (3.54.1: fixed). Host `.venv` 3.53.1: fixed. Debian stable (3.46.1) is affected too, so a new base image is no fix.

**The fix for Python (own proposal, the source named here):** a build stage `sqlite` in the Dockerfile compiles the sqlite.org autoconf tarball (version pinned in `ARG SQLITE_VERSION/NUM/YEAR`, 3.53.1) into `/opt/sqlite`, and the runtime stage copies `/opt/sqlite/lib` and sets `LD_LIBRARY_PATH`, so `_sqlite3` binds to it before the Debian library. The build **fails** (1) when `SQLITE_HASH` is empty, (2) when the downloaded tarball's checksum differs, (3) when the stage's Python does not report the pinned version, and (4) at the end of the runtime stage when the image's own Python **or** Node reports an affected version, using the same numeric rule as the app (`python/storage/sqlite_guard.py` and `scripts/db/sqlite-guard.js`). No pip dependency was added. **I cannot build or verify the image (no network, build is the owner's).** Re-pinned by the owner's decision of 2026-12-15 (sqlite.org/download.html lists only this release): SQLite 3.55.0, `sqlite-autoconf-3550000.tar.gz`, SHA3-256 `21ba795069fe2197759d1622c281c299e1953c6640c327bc5604e2b0a8367a27`, all as committed `ARG` defaults, no pasted checksum. The download URL is `https://www.sqlite.org/2026/sqlite-autoconf-3550000.tar.gz`; **the year directory 2026 is unconfirmed**. A wrong URL (`curl -f`) or a wrong hash fails the build inside the `sqlite` stage, which the deploy chain reaches before `podman-compose stop`. If the year is wrong, build with `SQLITE_YEAR=<year>` or change the default.

**One numeric check in both runtimes:** `is_affected(version)` / `isAffected(version)`, the same 23 cases in `tests/fixtures/sqlite-wal-reset.json` run by `test_sqlite_guard.py` and `sqliteGuard.test.js` (fixed and unfixed, both backport lines, the line borders 3.44.5/6 and 3.50.6/7, 3.51.2/3, 3.6.23 below the range).

**Writers record themselves (schema 4, table `db_writers`):** one row per runtime, origin (container or host) and library version, written **once per process start** by the first read-write `connect()` of the process (not per connect; a read-only open records nothing), plus one log line, and a stderr warning when the version is affected. A process that cannot record itself still works.

**Cutover guard (`python/storage/wal_guard.py`, used by `store_cutover.py cutover`):** it refuses a master cutover when any of these is affected: the host Python running the command, any recorded writer in `db_writers`, or the image's own Python or Node, **asked of the image** with `podman run --rm --entrypoint` (so a cutover with the server stopped and no container record yet is still checked); an image that cannot be asked also refuses. `--allow-affected-sqlite REASON` overrides it, writes a run record of the new type `storage` ("Storage change") with a warning issue that the Activity screen shows, and is never part of a deploy block. Registered in `scripts/run-history.js` and `src/modules/activity/runView.js`.

**B, Node responsiveness (temp data, `scripts/measure_node_busy.py` + `scripts/measure-node-busy.mjs`):** 20,000 history entries (48.5 MB), a Python process saving the whole history ledger in a back-to-back loop (the longest real write; one save 3.4 s here, in the test container's Python), Node measuring 5 runs per case on the same database.

| case | no writer, median | writer loop, median / worst | longest event-loop stall, writer loop |
|---|---|---|---|
| Jobs list: ledger read (read tx) | 134 ms | 120 / 135 ms | 131 ms (the synchronous parse; same without a writer) |
| Keep write, **before** (30 s busy timeout in Node) | 6 ms | 3034 / 4740 ms | **4736 ms** |
| health request behind a Keep write, **before** | 8 ms | 3041 / 3539 ms | **3533 ms** |
| AI budget read (Python child process) | 99 ms | 70 / 72 ms | 1 ms |
| Keep write, **after** (100 ms busy timeout, async retry) | | 2 / 3172 ms | **101 ms** |
| health request behind a Keep write, **after** | | 2 / 3018 ms | **101 ms** |

Findings: reads are never blocked by a writer in WAL; the AI budget read is a Python child (does not block the loop); the only in-process Node write is job state (Keep/status), and it parked the whole event loop for the length of the Python write, so a health request waited 3.5 s. **Fix (owner's rule, no worker threads):** Node's connection waits 100 ms (`NODE_BUSY_TIMEOUT_MS`), then `writeWhenFree` pauses asynchronously (50 ms) and tries again, for at most 20 s, then answers a controlled **503 `busy`**. The write itself still waits as long as the Python write holds the lock (3.2 s worst here); the server no longer does (longest stall 101 ms, one busy-timeout). `tests/js/db/busyWrite.test.js` holds the lock from another connection and checks that the loop keeps ticking and the write goes through after the release. Python keeps its 30 s timeout (its callers wait by design). The Jobs list's own 130 ms parse is the next thing the slim index (section 23) removes.

## 23. Stage 4a, the slim list index (built, behind the shadow flag) and the scored-store master cutover (not built) (2026-12-15)

Owner decision D. **Source of every element: owner decision 2026-12-15 unless marked "own".**

**What the audit found (own).** The Jobs list's rows are not read as SQL queries (that is 4b); the list code (`queryJobList`, shared with the browser) works on rows in memory. So "reads only the columns it needs" is done by what the index holds, not by a WHERE clause. In the list path the ad text (`description`) is read in exactly three places: the Search filter (`jobFilters.js`) and two clear-remote checks (`workAuthorization.js`: `workModeStateOf`, `feasibilityOf`, which feed the default order, the ranking layer and the visa filter). The facts, the marks and the engine's answer are read by several consumers (work mode, qualification band, fit tier) and stay in the row. The contract wording is a stamped field, not read from the text.

**Built.**
- `scripts/db/scored-slim.js` reads the scored rows from the database: `jobs.row_json` (the row without text and facts) plus `job_facts`, **without `job_text`**. Each row carries `_clearRemote`, the phrase `findClearRemote` finds in its text (or null), worked out once per text hash and kept per job (the memo of `clearRemoteText` keys on the whole text and keeps every ad alive, so the slim reader uses the same search without that memo). `workAuthorization.clearRemoteOf(job)` uses `_clearRemote` when the row has it and the row's own text otherwise: browser rows are unchanged.
- The text is read only where it is needed: a request with a Search term reads all texts for that request alone; the one-ad route, the chosen-rows route and the AI context read the texts of their own rows by primary key. The browser never sees `_clearRemote` (stripped).
- When it is used: `scored_jobs` = `shadow` and the database was filled from the very file that is there now (the recorded fingerprint is the file's inode, size and mtime), or (later) master. Any other case, or any database trouble, reads the file as before. **Off by default: it applies only after the owner sets the flag `scored_jobs` to `shadow`** (`store_cutover.py flag scored_jobs shadow`).
- **Identical output (test `tests/js/db/slimIndex.test.js`):** the same data is served from a file root and from a shadow root, and a seeded battery (both modes, 17 filter sets including Search with one or several terms and an older client's single string, four sorts, pages, ids, recent, counts, the one-ad route, the chosen-rows route, the AI context) must answer equal, `revision` aside, over two lists: a mixed one, and one where every score and date is equal so that only the clear-remote phrase decides the order. Mutation checks: forcing `_clearRemote` to null fails the tied list; not reading the texts for Search fails both; a file changed after the refresh is read as the file.
- **One authority per field (test `tests/python/test_storage_column_authority.py`):** for scored jobs, history, filtered ads and the AI ledger every mirrored column equals the field of the stored document (verified by changing a column mapping), and the columns nobody fills (`salary_min_eur`, `salary_max_eur`, `ad_language_foreign`, `rank_excluded`, `protected_ad`) stay NULL so no query can trust them. Job state has no row_json: its columns are the data.

**Measured (synthetic, 19,500 rows, 116 MB of JSON, 5 KB of text and 12 requirements per row; `scripts/measure-slim-index.mjs`, `scripts/measure_recalc_commit.py`):**

| | the file way (today) | the slim way |
|---|---|---|
| list index build | 457 ms (parse + import) | 238 ms warm; 1.2 to 1.3 s the first time in a process (the clear-remote phrase of every text, once) |
| heap held by the index | 130 MB | 38 MB |
| a Search request | as before | + 110 to 120 ms (all texts read once, then released) |
| the text of one ad | in memory | under 1 ms by primary key |

**EXPLAIN QUERY PLAN of the real list reads (temp data):** `SCAN jobs`, `SCAN job_facts`, `SCAN job_text` (each a whole-table read, by design), `SEARCH job_text USING INDEX sqlite_autoindex_job_text_1 (job_id=?)` for one ad, `SEARCH store_docs USING INDEX ... (store=? AND key=?)`. **No index is added**: nothing in these reads filters or sorts by a column, so an index could only cost writes. `jobs_list` and `jobs_band` from schema 1 are used by no query today (they are for 4b, after stages 5 and 6); `PRAGMA optimize` found nothing to do. Decision: add an index only with the first SQL list query that needs it.

**Recalculate's final commit if the scored store were master (`measure_recalc_commit.py`, one whole-store replace in one write transaction, every row changed, a reader polling during the commit):** 19,500 rows: 1.51 s, WAL 132 MB after the commit, 0 after a checkpoint (0.01 s), database 131 MB, the reader's slowest answer during the commit 10 ms. At 5x (97,500 rows, 582 MB of JSON): 8.35 s, WAL 660 MB, checkpoint 0.07 s, database 657 MB, the reader's slowest answer 61 ms. So the commit scales linearly (about 15 s per 1 GB of JSON here), readers are never blocked, and the WAL is about the size of the database during the commit: the data folder needs that much free room. This is the number the plan left open (section 21).

**NOT built: the master cutover of `scored_jobs` and `manual_jobs`.** Reason (a finding, not a stop for a product rule): the scored file is read or written by about 30 production programs, and Recalculate passes it through several steps in sequence (classification, enrichment, kept-ad rescoring, the engine, scoring, protected audit, the importers of single ads and manual jobs, the backup, tailoring, outreach and the application store). The stage 3 pattern (a master read for every direct reader, a meta test that fails on a new direct open, cutover and rollback commands, backups that export from the database) applies, but it is a package of the size of stage 3 on the busiest file of the pipeline, and a half-routed reader would silently read a frozen file. I did not start it rather than route it in part. The package, in the order I would build it: (1) the inventory as a meta test like `test_storage_master_readers.py`; (2) `master.read/write` for `scored_jobs` and `manual_jobs` (flags allowed `sqlite`), Recalculate's output as one transaction (numbers above); (3) Node: `job-list.js`, `application-store.js`, `count-owner-states.js`, `run-tailor.js`, `backup-handler.js`, `auto-backup.js`; (4) cutover, rollback, snapshot before Recalculate (already built for any master store); (5) the owner's run. Until then the slim index works in shadow, which already gives the heap and build-time gain above without moving any master.

## 24. Stage 4a, the scored-store master cutover (built on temp data, not run on the real data) (2026-12-15)

Done before stage 4b although the owner's list names 4b first (own technical decision, Code's; the owner may veto): a SQL list query is only correct when the database is the authority for the scored rows. In shadow the database can trail the file, so 4b on top of a shadow store would have to fall back to the file on every doubt. Master first removes that doubt.

- **Flags.** `scored_jobs` and `manual_jobs` accept `json | shadow | sqlite` (Python `storage_config.py`, Node `scripts/db/storage.js`, the two twins). Cutover, `rollback-check`, rollback and the verified reverse export are the generic `scripts/store_cutover.py` machinery; `cutover.STORES` gained both names. Source: the stage 3 design (section 20), unchanged.
- **One access layer.** Python: `python/job_scoring/scored_store.py` (`read`, `exists`, `write`, `stamp`; a path that is not the canonical `<data>/jobs/` file is a plain file, so a scratch copy never reaches the database). Node: `readJobsFile`, `jobsFileExists`, `jobsFileMtime`, `readJobsMeta`, `readScoredDocument`, `readManualDocument` in `scripts/master-store.js`. About 30 readers and writers were routed (Python: run_pipeline, run_scoring, run_budget, jobops_fit, import_job_url, manual_jobs, engine_missing, protected_audit, job_derived, signal_log, the three resume_generator tools, audit_utils, expiry_check, source_analytics, lifecycle_report; Node: job-list, application-store, backup-handler, count-owner-states, list-active-groups, manual-job-delete, run-job-import, run-outreach, run-rescrape, run-scoring, run-tailor, api/routes/scoring, api/routes/system, api/app-config). Analysis and calibration tools that name the frozen files are listed in `tests/python/test_storage_master_scored_readers.py` and are not routed.
- **Recalculate.** One whole-store replace in one write transaction (numbers in section 23: 19,500 rows 1.51 s, WAL 132 MB, reader max 10 ms; 5x 8.35 s, WAL 660 MB, reader max 61 ms). The file backup before a re-score (owner decision 2026-11-23, keep 3) is replaced in master mode by the verified `recalculate` database snapshot taken first on the recorded route (last 3 kept, same count); a snapshot that fails stops the Recalculate.
- **Cheap probes (advisor review).** "Does the scored list exist" is one `SELECT EXISTS` and the pipeline-health meta is one `store_docs` row: neither builds the 116 MB document. The document is built only when a reader needs the rows (the list uses the slim index and never builds it).
- **Tests (temp data only).** `test_storage_master_scored.py` (Recalculate gives the same list in both modes and no file is written, a snapshot exists, every row-merge writer lands in the database and never in the frozen file, canonical path only, an unreadable database raises and is never taken for "no file", cutover imports afresh and rollback gives a verified file, a shadow refresh refuses a master); `masterJobsDocument.test.js` (the document Node composes equals the imported file and equals what Python reads back; mutation-checked by dropping the facts); `slimIndex.test.js` (the list, the search and one ad from a master store equal the file way, the frozen file unreadable); `test_storage_master_scored_readers.py` (whole-file and line-level: a new direct open of either file fails; mutation-checked in `application-store.js`).
- **Deploy.** Run per store, owner only: `store_cutover.py cutover scored_jobs --confirm`, then `cutover manual_jobs --confirm` (add `--allow-missing` only when `manual_jobs.json` does not exist), `verify_sqlite.py --store scored --store manual`, restart, `rollback-check` for both.

## 25. Stage 5, paid answers (built on temp data, not run on the real data) (2026-12-15)

Order: stage 5 follows the plan (5, 6, then 4b, then 7); the scored-store master cutover (section 24) went first because 4b needs it.

- **Scope (own technical decision, owner may veto).** The three caches that `paid_journal.py` protects: `fit3.json`, `jobops-fit.json`, `qualification.json`. Each is its own flag (`paid_fit3`, `paid_jobops`, `paid_qualification`; `json | sqlite`) with the generic cutover, `rollback-check`, rollback and verified reverse export (`porting.PaidFit3/PaidJobops/PaidQualification`, rows in `paid_answers`, the other top-level keys in `store_docs`; `fingerprint` and `cost_usd` stay NULL, the ledger owns the money). They are named explicitly (`--store paid_fit3`), never part of a default import. NOT moved: `engine.json`, `fit-assessments.json`, `competency-grouping.json`, the calibration caches (rewritten whole at the end of a step, not journaled; derived or retired) and `reading-answers.journal` (its sink is the ledger, which is already master).
- **How an answer is protected.** In master mode `paid_journal.append` commits the answer in ONE write transaction (synchronous FULL, WAL) the moment it arrives, `clear` has nothing to do, `overlay` returns the database's entries (never the frozen file), `merge_into_store` / `write_store` are one transaction, the file copies before a write are replaced by the verified snapshot before a Recalculate. A cutover refuses while a `.journal` file of that cache exists (a stopped run must fold it in first).
- **The crash test** (`test_storage_paid_answers.py`; a real subprocess killed at: reply received and not written, killed inside the write (journal: a cut line; database: an open transaction), answer committed before the ledger result, finished; then a retry after the restart; both ways, same expectations; mutation-checked): a committed answer is found by the retry (no second payment), a reply that never became durable is paid again in both ways (nothing can prevent that), the earlier answers survive, no duplicate ledger row, a result belongs to its reservation. Result: 8 of 8 cases give the same outcome for the database as for the journal.
- **`paid_journal.py` stays.** The file path is still the one in production until the owner runs the cutover of a cache; the module is removed only after the cutover has been run and observed, and only the Python runtime can pay today (the Node side pays through the same Python gate). Not removed in this package.
- **Node.** `readPaidDocument` (backup of a master cache from the database; restore refuses it as for the ledger). Node never reads or writes a cache file otherwise.
- **Deploy.** Per cache, owner only: `store_cutover.py cutover paid_fit3 --confirm` (and `paid_jobops`, `paid_qualification`; `--allow-missing` for a cache file that does not exist), then `verify_sqlite.py --store paid_fit3 ...`, restart, `rollback-check`.

## 26. Stage 6, the application tracker (built on temp data, behind two flags, not run on the real data) (2026-12-16)

- **Schema 5** (`0005_applications.sql`): `applications` (id, `job_id` = posting.jobId, `created_at`, the record without its events), `application_events` (primary key application and seq; event id, `at`, `type`, the event JSON), `application_settings` (one key per row). Mirrored columns equal the stored fields (tested); the JSON is the authority.
- **Two flags**, `applications` and `application_settings` (`json | sqlite`; the generic cutover imports exactly one file each; an event log with a gap is refused). Cutover, `rollback-check`, rollback, verified reverse export are the stage 3 machinery. They are named explicitly (`--store applications`).
- **Node.** `application-store.js` `loadStore`, `saveStore`, `loadSettings`, `saveSettings` branch on the flag; the append-only guard runs first, as before, then ONE write transaction inserts new applications, updates a changed record and appends only the NEW events (`master-store.js`). The process-local lock stays (nothing else writes the tracker: Python only reads it). A busy database is a controlled 503 for the click, never a wait (100 ms busy timeout, section 22). Backup, restore-merge backups, the migration backup, the file snapshot script and the cache stamp of the list read the database's documents, never the frozen files; the id exporter's hash and Python's retention check use `sha256("db:<revision>")` in master mode.
- **Delete manual job.** Unchanged and still correct: the tracker check and the delete run under the application lock and Python's pipeline lock. `applicationNamesJob` (one indexed query) exists for a later single-transaction check; not wired, so no product behaviour changed. Open for the owner: a true single transaction across the manual job and the tracker needs Python to do the check (the plan's wording); not done because Node is the only tracker writer and the two locks already serialise it.
- **Tests (temp data):** `masterApplications.test.js` (same store after the real cutover, writes land in the database and the frozen file never moves, the guard refuses a rewrite, a second application survives), `test_storage_applications.py` (exact import, columns, rollback, gap refused, line-level meta test), table lists.
- **Deploy** (owner, per store): `store_cutover.py cutover applications --confirm`; `cutover application_settings --confirm --allow-missing` only if `settings.json` does not exist; `verify_sqlite.py --store applications --store application_settings`; restart; `rollback-check` for both.

## 27. Pass criteria measured on synthetic data, and what stays open (2026-12-16)

`scripts/measure-list-click.sh` (temp roots only), scored list master, job_state in the database, 19,500 rows (1x) and 97,500 rows (5x):

| Criterion | Threshold | 1x | 5x |
|---|---|---|---|
| Warm click, median | 0.3 s at 1x | 89 ms (max 296 ms) | 482 ms (max 1469 ms) |
| 5x click | under 1 s | - | **FAILED at the worst click (1.47 s); median passes** |
| First list, cold | none | 1.47 s | 10.2 s |
| First click after a scoring write | no whole rebuild | 449 ms, next click 88 ms | 2.17 s, next 431 ms |
| Single-row state write | 50 ms | 2 ms | 2 ms |
| Node RSS after first list | 1 GB | 217 MB | 537 MB |
| `verify_sqlite.py` (scored, manual, 1x) | clean | clean, 0 foreign-key violations | - |

The 5x worst click fails its pre-registered criterion and is reported as failed, not tuned. The remedy the plan names is stage 4b (filters, sort, counts as SQL queries); it is NOT built: the current list code (about 2000 lines shared with the browser) needs a zero-difference port and its own package. Stage 7 (remove JSON paths, reduce the flock) is NOT done on purpose: it is only safe after the owner has run and observed the cutovers; removing the file paths now would break every store still on `json`.

## 28. Data classes (owner brief 2026-12-16; no schema change)

The map is `python/storage/data_classes.py`; `tests/python/test_storage_data_classes.py` fails on an unclassified table or column, on a private column in a catalog or analysis table, and on database access outside the repositories. Classes: **catalog** (what a posting says), **analysis** (candidate-independent reading of the ad), **private** (depends on the candidate or records an owner action), **operational** (keys, versions, costs, run records, migration bookkeeping).

| Table | Class | Note |
|---|---|---|
| `discovered_jobs`, `job_text`, `history_text`, `job_history` | catalog | `job_history` is the board's lifecycle of the ad (first / last seen, closed), not the owner's |
| `job_facts` | analysis | `llmFacts`: read from the ad text alone (enrichment never sees the candidate) |
| `jobs` | mixed, by column | catalog: id, url, match key, title, company, location, provider, work mode, remote, posted, seen, closed, salary, deadline, foreign-language flag; analysis: `read_status`; private: match score / label / priority, job-ops score and currency, qualification, match percent, apply recommendation, blocked, rank excluded, `protected_ad`, `is_manual`; operational: scoring version, row version, rev, updated at |
| `filtered_ads` | private | why an ad was filtered depends on the candidate's settings |
| `paid_answers` | mixed, by feature | `fit3` analysis (ad and closed lists only); `jobops_fit`, `qualification` private (they saw the profile) |
| `job_state`, `manual_jobs`, `applications`, `application_events`, `application_settings` | private | |
| `ai_ledger`, `runs`, `history_meta`, `db_writers`, `schema_migrations` | operational | |
| `store_docs` | mixed, by store | the document parts of the stores above; `master/*` and `shadow/*` are operational |

**Mixed documents (not split).** In a scored row (`jobs.row_json`): catalog = `jobId`, `title`, `company`, `location`, `jobUrl`, `provider`, `site`, `datePosted`, `salary`, `employmentType`, `isRemote`, the ad text (moved to `job_text`); analysis = `llmFacts` (moved to `job_facts`); private = everything the candidate or owner made: `matchScore`, `matchLabel`, `priority`, `eligibility`, `blockedBy`, `fit*`, `jobops*`, `qualification*`, `engine*`, `reasons`, `status`, `keep`, `notes`, `extraLinks`, `sourceUrl`, `tailoredAssets`, `applicationTracking`, `manualEntry`. In a ledger entry (`job_history.entry_json`): `job` is catalog (text in `history_text`), the lifecycle fields are catalog, `facts` analysis, anything the owner set (Keep, notes) private.

**One door.** Python: only `python/storage/` imports `sqlite3` or runs SQL (the Stapply provider uses DuckDB, a different database). Node: only `scripts/db/` and the three repositories `master-store.js`, `job-state-store.js`, `db/scored-slim.js` touch the driver or prepare statements; `application-store.js` reaches the database through `master-store.js` (which re-exports `BusyError`).

**SHARED_JOB_DB_PLAN C1 (one stable job id plus an alias-key table): the gap.** Neither exists. `job_id` is still the per-provider hash (hash function and input differ per provider); `jobs.match_key` (`url:` or `tcl:` key) and `job_history.posting_key` (`dedupe_jobs.posting_key`) are two derived join keys stored as columns, not an alias table, and nothing maps an old `job_id` to a global one. Recorded here, no schema change: a catalog id and an `ad_aliases (alias_key, job_id)` table are a later migration, to be designed together with the shared-analysis benchmark.

## 29. TD-02, the browser as a second master: inventory and design (2026-12-16; design only, NOT built)

Owner sequence (2026-12-16): the server is the only master, one-way, no return. The Applications and application_settings cutover (stage 6) waits for this.

**Inventory (from the code, no data read).**
- *Browser storage keys* (`src/modules/browserStorage/allowlist.js`): allowed UI state only (screen, tabs, filter memory, theme, sidebar, notices, demo flag, two profile-sync flags). Tolerated until migrated: `job-dashboard-candidate-profile`, `-candidate-intelligence`, `-discovered-jobs`, `-pipeline-state`, `-ai-chat`, `-ai-memory`, `-ai-cache`, `-ai-usage`, `-ai-settings`, `-discovery-options`, `linkedin_li_at`. The one key that holds worked-ad data is **`job-dashboard-discovered-jobs`** (the whole list, `loadJobs` / `saveJobs`).
- *`saveJobs` callers* (whole-list writes): `jobsStore.js`, `jobStorage.js`, `JobsHolder.jsx`, `SettingsHome.jsx`, `OutreachDashboard.jsx`, `ApplicationHome.jsx`.
- *What only the browser's copy of a row holds* (`OWNER_ROW_FIELDS` in `jobListClient.js`): `tailoredAssets`, `aiInsights`, `outreach`, `notes`, `extraLinks`, `sourceUrl`, `sourceChoice`, `keptRescoredAt`; plus `applicationTracking` and the status value `applied_manually` (legacy of the tracker).
- *Already on the server (no new structure):* status and Keep (`job_state`, per-ad route with `baseEntry`), applications, events and settings (stage 6 tables; `applied_manually` / `applicationTracking` are migrated into them by `legacyTracking.js` / `migrateApplications`), hand-entered jobs (`manual_jobs`; their notes and extra links are in the row), tailored files (`data/resumes/<jobId>/`, with `tailoredAssets` the browser's index of them).
- *Gap against the stage 6 tables:* `notes`, `extraLinks`, `sourceUrl`, `sourceChoice`, `outreach`, `aiInsights`, `tailoredAssets` (the index), `keptRescoredAt` have no table. `applications*` already holds everything about an application, so none of these duplicates it.

**Design.**
- One new table `ad_owner_data (job_id PK, notes, extra_links_json, source_url, source_choice, outreach_json, ai_insights_json, tailored_assets_json, kept_rescored_at, rev, updated_at)`: private class (data map, section 28), one row per ad, per-ad routes `GET/PATCH /api/jobs/:id/owner` with `rev` compare-and-set (the `job_state` pattern); no whole-list route accepts these fields any more.
- One-time import: the browser posts its list once to a preview route that answers counts (ads, fields per kind, conflicts with existing rows) and writes nothing; the confirm route imports **per ad as a union** (existing server rows win, nothing deleted), verifies every ad read back equal, and only then answers `verified`. The browser removes `job-dashboard-discovered-jobs` per key only after `verified` and an owner confirmation; until then it keeps everything (idempotent: a second run changes nothing). One-way: nothing is copied back.
- After the import `saveJobs` writes nothing to the server and the key is gone; the screens call the per-ad routes.
- **Privacy rule:** `ad_owner_data` and the application tables are never read by an AI payload builder (`ai-redact.js` and the context builders get a static test: no import of the owner-data repository; manual-job `notes`, `extraLinks`, `sourceUrl` stay owner-only as today).
- Flag `ad_owner_data` (`json | sqlite` meaning: browser-only | server master), behind which the routes and import exist; off by default.
- Sizes: S for the table and routes, M for the import and screen changes, L overall; **not started in this package** (usage and review order: the design needs your veto first because `saveJobs` has six callers and OutreachDashboard and ApplicationHome write the whole list today).

## 30. Deploy after `stage3-wal-ready-2` (2026-12-16)

One flat `; and` chain: any failing step stops everything after it. Applications and application_settings are NOT in it (they wait for TD-02). No `--allow-missing`: if a cutover refuses with "no file", that store is absent; decide then (for `manual_jobs` and the three caches it means genuinely empty) and re-run only that step with `--allow-missing`. Verification of every cut-over store runs BEFORE the server starts; each store gets its rollback-check after.

## 31. Stage 4b as built: where the list's time went, and what was done about it (2026-12-16)

**Measured cause (CPU profile of the warm clicks at 5x, before any change).** The per-click cost was not the shape of a query: it was the same per-row derivation worked out again on every click over 97,500 rows (`pairRows`, `composeJobList` and the status / tracking overlay, `companyParts` / `foldName` for the company facet, `getUniqueSites` / `getUniqueProviders`, the window), and on a cold start the clear-remote regular expressions over every ad text (5.9 s of the 6.9 s cold list). Search read every ad text into memory.

**What was built (own design; source named per part).**
- *Kept filter-independent part* (`src/modules/jobs/jobListQuery.js`, `baseFor`): composing the lists, the status and tracking overlay, the Recommended window and its split, the stats, the facets and the class options are worked out once per set of inputs and kept (last 3). The same functions are called with the same inputs, so an answer is the unkept answer by construction; `listBaseCache.off` is the oracle switch the test uses. Source: the revision-tuple idea of job-ops `getJobsRevision` (`jobs.ts` 243-272: `max(updatedAt):count` as the cache key), here as input identity plus the small values. Deviation: job-ops filters on the client and keeps nothing server side.
- *The list's reference time is the request time cut to the minute* (`listReference`, `scripts/job-list.js`): own proposal, the owner may veto. Needed so the kept part can be reused; ages and the Active period count days.
- *Search over the ad text in the database* (`scripts/db/scored-slim.js` `readScoredTextMatches`): SQL `instr(lower(description), term)` narrows, the two characters whose JavaScript lower case is ASCII (U+0130, U+212A) and a text with no kept flag are judged by the JavaScript test, and a term with a non-ASCII letter or a white space is judged by JavaScript on every text (a term with white space can span two fields). The row carries the matched terms in place of its text for the filter. No text is held; the matches of a term are kept for the index.
- *Migration 0006, `job_text_derived`* (analysis class): the clear-remote phrase and the `odd` flag of each ad text under the text's hash and the rule's name (`CLEAR_REMOTE_VERSION`, a hash of the patterns and the function), written by the Node server on first use, never by Python. No foreign key (a store replace would cascade them away).
- *Kept row parses*: a store replace re-parses only the rows whose stored JSON (or facts) changed.
- *From job-ops, taken as is*: the slim explicit projection of `getJobListItems` (no description in the list rows; here the slim index already existed) and the GROUP BY counts of `getJobStats` (here `statusCounts` stays the one definition, so not ported).

**Not built, and why (decision for the owner, who may veto).** The filters, sort, counts, window and paging are NOT SQL queries. The profile above shows the time was derivation, not query shape; the kept part removes it with zero difference by construction and the parity battery (`tests/js/jobListParity.test.js`, `jobListKeptBase.test.js`, `db/slimIndex.test.js`, `db/textMatches.test.js`) holds it. A SQL port would add per-row derived tables for the two thousand lines of list rules and a second implementation to keep identical, for a speed-up the criteria no longer ask for. If the owner still wants it (for example to drop the 600 MB working set at 5x), it is a separate package on top of this one. EXPLAIN QUERY PLAN of the queries that exist: the Search match is `SCAN job_text` (a substring has no index) with `SEARCH job_text_derived USING INDEX sqlite_autoindex` (primary key); the row, fact and hash reads are full scans by nature; the purge uses the primary key of `job_text`. No index added; `PRAGMA optimize` runs after the derived rows are written.

**Measured, same script and conditions as section 27 (`scripts/measure-list-click.sh`, scored master, job_state in the database, temp roots, no profiler; one run each, the worst click varies by run).**

| Criterion | Threshold | 1x before | 1x now | 5x before | 5x now |
|---|---|---|---|---|---|
| Warm click, median | 0.3 s (1x) | 95 ms | **21 ms** | 463 ms | **94 ms** |
| Worst warm click | < 1 s (5x) | 363 ms | **191 ms** | 1447 ms (FAIL) | **966 ms** (first Search of a term; 901 after a restart) |
| First list, cold (backfill of the phrases) | none set | 1.49 s | 1.59 s | 6.9 s | 7.0 s |
| First list after a restart (phrases kept) | none set | - | 0.55 s | - | 2.7 s |
| First click after a scoring write | no whole rebuild | 565 ms | **328 ms** | 2.1 s | **1.7 s** (next click 86 ms) |
| Single-row state write | 50 ms | 2 ms | 2 ms | 2 ms | 2 ms |
| Node RSS after first list | 1 GB | 218 MB | 241 MB | 535 MB | 636 MB |

Open: the first click after a scoring write still re-reads and re-imports the rows (0.7 s read, 0.4 s import, 0.4 s compose at 5x); only the parse is saved. The 5x worst click passes by 34 ms on this run; the margin is thin. The first list after the deploy pays the 7 s backfill once (the first request), then restarts take 2.7 s.

### 31.1 Closing stage 4b (owner decision 2026-12-16: no SQL port, no second copy of the list rules)

Built on top of section 31: the slim read hands out the same row object while a stored row and its phrase are unchanged, and the server imports only rows it has not seen (`importScored`, `scripts/job-list.js`); Search uses `LIKE` (ASCII case folding like `lower()`, no lower-cased copy of each text: about twice as fast at 5x), with `%`, `_` and `\` in a term escaped. Search parity: the seeded battery of `tests/js/db/slimIndex.test.js` now asks Serbian letters in both cases (č ć š ž đ, Č Ć Š Ž Đ), their Latin lookalikes, a two-word term, and the characters U+0130 and U+212A, against the file-built list. `tests/js/db/textMatches.test.js` asks the SQL path with ASCII terms only, where an ad holding only U+0130 or only U+212A can match only through the `odd` flag; with the flag's default turned to 0 the test fails (the first version of the test sent a non-ASCII term in the same call, which sends every text to JavaScript, so that mutant survived; it does not now). SQL cannot judge those two characters: in SQLite 3.54.1 `lower('İ')` and `lower('K')` are unchanged (no ICU), while JavaScript gives "i" + a combining dot and "k".

**Click after a scoring write, at 5x: 1.26 to 1.48 s (median 1.40 s), was 1.7 to 2.1 s; the next click 78 ms. The "recompose only the rows that changed" part is NOT done, deviation recorded.** What is left per write: reading the rows, facts and hashes from the database (about 0.5 s of full scans; the text hash sits after the ad text in the `job_text` record, so it is read through the text's overflow pages) and the whole-list compose (about 0.4 s), which pairs copies of an ad, groups reposts and fills the Recommended window across all rows, so one changed row can change other rows' entries. Recomposing only changed rows would need a per-entry cache inside `composeJobList` keyed by every input of an entry (route row, state, applications, the time, mutes), i.e. new architecture. At 1x the same click is 250 to 280 ms.

**Five runs each, `scripts/measure-list-click.sh` (full, with the one-time backfill) and a restart of the same database (`MEASURE_RESTART=1`), temp roots, no profiler; min / median / max:**

| Criterion (threshold) | 1x | 5x |
|---|---|---|
| Warm click, median (1x 0.3 s) | 20 / 20 / 23 ms | 95 / 99 / 101 ms |
| Worst warm click (5x under 1 s) | 149 / 154 / 219 ms | **667 / 723 / 738 ms** (after a restart 685 / 729 / 735) |
| First list, cold with the one-time phrase backfill | 1461 / 1630 / 1666 ms | 7019 / 7154 / 7285 ms |
| First list after a restart (phrases kept) | 539 / 556 / 595 ms | 2448 / 2515 / 2578 ms |
| First click after a scoring write | 250 / 253 / 281 ms | 1259 / 1400 / 1480 ms |
| Next click | 16 / 17 / 19 ms | 75 / 78 / 80 ms |
| Single-row state write (50 ms) | 2 / 2 / 2 ms | 2 / 2 / 9 ms |
| Node RSS (1 GB) | 233 / 234 / 239 MB | 601 / 605 / 606 MB |

The one-time phrase backfill after the deploy costs about 1.1 s at 1x (cold 1.63 s against 0.56 s after a restart) and about 4.6 s at 5x. The earlier single run that passed by 34 ms was an earlier build (`instr(lower())`: 900 to 1009 ms over five runs, one run over 1 s); the `LIKE` change is what moved the worst click to 667 to 738 ms.

## 32. TD-02 as built: the owner's per-ad data on the server (owner brief 2026-12-16)

**Overlap check before creating a table (owner's condition).** `job_state` holds status and Keep per match key; its `status` column is a CHECK-ed enum and its writes emit signals, so the browser's notes, outreach and the rest do not belong in it. The stage 6 tables hold an application (a frozen posting snapshot, the attempt, the events) and its contacts, for an ad the owner applied to; the browser's per-ad fields exist for every ad, applied or not, before any application, and are not application events. The two legacy fields that do overlap are already moved: `applicationTracking` and the `applied_manually` status are migrated into the application store (`legacyTracking.js`, `migrateApplications`) and are NOT part of the new table; `saveJobs` stops carrying them. Decision: no existing structure can hold the other fields without bending its meaning, so one new table, `ad_owner_data` (migration 0007), and it shares `job_state`'s key (the match key, so a re-found ad keeps its notes under a new job id) instead of inventing a second identity. Source: own design; the per-ad record with its own revision is the shape of job-ops `jobs.ts` (`updateJob` by id) and its `jobNotes` table, with the deviation that the owner's fields are one row per ad here, not a notes table.

**Fields** (`OWNER_FIELDS` in `scripts/ad-owner-store.js`, the same eight as `OWNER_ROW_FIELDS` of `jobListClient.js`): notes, extraLinks, sourceUrl, sourceChoice, outreach, aiInsights, tailoredAssets (the index; the tailored files stay under `data/resumes/<jobId>/`), keptRescoredAt. Each is stored as JSON text with a shape check and a size limit; a field outside the list is refused (status and tracking are not owner data here).

**Routes** (`/api/jobs/owner`, no whole-list route): `GET` (the rows), `POST /patch` (one ad, compare-and-set on `rev`, `baseRev` null for "I saw none"; 409 `stale` with the current row), `POST /import/preview` (counts only), `POST /import` (confirm and the preview's hash). Flag `ad_owner_data` in `storage.json` (`json` default = off, the browser still holds the data; `sqlite` = the server does; set with `store_cutover.py flag ad_owner_data sqlite`, no file to cut over).

**The one-time import** (per ad, never a whole list): an ad with no server row is added; a row with the same values is left; a row that differs is a conflict, listed by ad id and field names only, and is NEVER overwritten unless the confirm names it in `resolutions` (`server` keeps the server's, `browser` writes the browser's fields: an explicit choice). The preview's hash covers the server's rows, so a server write after the preview refuses the import (409 `stale_preview`). The answer reads the rows back and says `verified` (every ad is on the server as the browser had it, or as the owner resolved it) with counts; the browser keeps its copy until `verified`.

**Privacy.** `ad_owner_data` is class private (`data_classes.py`); `tests/js/adOwnerPrivacy.test.js` fails if an AI, redaction, gate or tailoring module (JS or Python) imports the store or names the table or the routes, and checks that a row holding every owner field puts none of their values in any feature's context or redaction hints (a contact's name and e-mail go into the hints on purpose, to be stripped; nothing else does).
