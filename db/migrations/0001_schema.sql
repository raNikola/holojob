-- Holojob database, schema 1 (docs/redesign/SQLITE_MIGRATION_PLAN.md section 3). Read and applied by both runtimes (scripts/db, python/storage).
-- Rules: STRICT tables (SQLite 3.37+; the keyword is the only engine-specific part, the CHECKs stay if it is dropped); INTEGER, REAL, TEXT only;
-- JSON is TEXT written and read by application code; ISO-8601 text for times; no triggers, no views, no AUTOINCREMENT.
-- schema_migrations itself is created by the runner, not here, so that it exists before the first file is looked up.

CREATE TABLE jobs (                          -- the scored row without the ad text and the read facts
  job_id TEXT PRIMARY KEY, identity_url TEXT, match_key TEXT NOT NULL,
  title TEXT NOT NULL, company TEXT, location TEXT, provider TEXT, work_mode TEXT, is_remote INTEGER CHECK (is_remote IN (0,1)),
  posted_at TEXT, first_seen TEXT, last_seen TEXT, closed_at TEXT, is_manual INTEGER NOT NULL DEFAULT 0 CHECK (is_manual IN (0,1)),
  salary_min_eur INTEGER, salary_max_eur INTEGER, apply_deadline TEXT,
  match_score REAL, match_label TEXT, priority TEXT, jobops_score INTEGER, jobops_current INTEGER,
  qualification TEXT, match_percent INTEGER, apply_recommendation TEXT, blocked INTEGER NOT NULL DEFAULT 0 CHECK (blocked IN (0,1)),
  read_status TEXT, ad_language_foreign INTEGER, rank_excluded INTEGER, protected_ad INTEGER,
  scoring_version TEXT, row_json TEXT NOT NULL, row_version INTEGER NOT NULL, rev INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL
) STRICT;
CREATE INDEX jobs_match_key ON jobs (match_key);
CREATE INDEX jobs_list ON jobs (closed_at, jobops_score);
CREATE INDEX jobs_band ON jobs (qualification, match_percent);

CREATE TABLE job_text (job_id TEXT PRIMARY KEY REFERENCES jobs (job_id) ON DELETE CASCADE, description TEXT NOT NULL, text_hash TEXT NOT NULL) STRICT;
CREATE TABLE job_facts (job_id TEXT PRIMARY KEY REFERENCES jobs (job_id) ON DELETE CASCADE, fingerprint TEXT NOT NULL, facts_json TEXT NOT NULL, row_version INTEGER NOT NULL) STRICT;

CREATE TABLE job_history (
  job_id TEXT PRIMARY KEY, first_seen TEXT NOT NULL, last_seen TEXT NOT NULL, closed_at TEXT,
  absent_runs INTEGER, absent_since TEXT, last_listed_at TEXT, entry_json TEXT NOT NULL, row_version INTEGER NOT NULL, rev INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE TABLE history_meta (key TEXT PRIMARY KEY, value_json TEXT NOT NULL) STRICT;    -- lastImport, lastPartial, sourceRuns, version

CREATE TABLE discovered_jobs (job_id TEXT PRIMARY KEY, row_json TEXT NOT NULL, row_version INTEGER NOT NULL) STRICT;
CREATE TABLE filtered_ads (job_id TEXT PRIMARY KEY, reason TEXT NOT NULL, row_json TEXT NOT NULL) STRICT;
CREATE TABLE manual_jobs (job_id TEXT PRIMARY KEY, row_json TEXT NOT NULL, row_version INTEGER NOT NULL, rev INTEGER NOT NULL DEFAULT 0) STRICT;

CREATE TABLE job_state (
  match_key TEXT PRIMARY KEY, job_id TEXT NOT NULL, status TEXT NOT NULL CHECK (status IN ('new', 'saved', 'rejected')),
  status_at TEXT, keep INTEGER NOT NULL DEFAULT 0 CHECK (keep IN (0,1)), rev INTEGER NOT NULL DEFAULT 0
) STRICT;

CREATE TABLE ai_ledger (
  id INTEGER PRIMARY KEY, at TEXT NOT NULL, feature TEXT NOT NULL, provider TEXT, model TEXT, class TEXT NOT NULL,
  cost_usd REAL NOT NULL, tokens_in INTEGER, tokens_out INTEGER, outcome TEXT NOT NULL, row_json TEXT NOT NULL
) STRICT;
CREATE INDEX ai_ledger_at ON ai_ledger (at);

CREATE TABLE paid_answers (
  feature TEXT NOT NULL, answer_key TEXT NOT NULL, fingerprint TEXT, answer_json TEXT NOT NULL, cost_usd REAL,
  created_at TEXT NOT NULL, row_version INTEGER NOT NULL, PRIMARY KEY (feature, answer_key)
) STRICT;

CREATE TABLE runs (run_id TEXT PRIMARY KEY, kind TEXT NOT NULL, started_at TEXT NOT NULL, finished_at TEXT, status TEXT, record_json TEXT NOT NULL) STRICT;
-- Stage 6 (applications, application_events, application_settings) is a later migration file.
