-- Schema 7 (TD-02): what the owner holds about one ad that the scored list does not (notes, extra links, source URL and choice, outreach, AI insights, the index of tailored files,
-- the Keep re-score time). One row per ad, keyed like job_state by the ad's match key (a re-found ad keeps its notes under a new job id). Each field is stored as JSON text, NULL = none.
-- It does not repeat the application tracker (an application, its events and contacts are the stage 6 tables) nor job_state (status and Keep): no column here is theirs.
-- `rev` counts the writes of the row: the per-ad compare-and-set of the routes. Private class: never read by an AI payload builder (a test keeps it so).
CREATE TABLE ad_owner_data (
  match_key TEXT PRIMARY KEY, job_id TEXT NOT NULL,
  notes TEXT, extra_links TEXT, source_url TEXT, source_choice TEXT, outreach TEXT, ai_insights TEXT, tailored_assets TEXT, kept_rescored_at TEXT,
  rev INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL
) STRICT;
CREATE INDEX ad_owner_data_job ON ad_owner_data (job_id);
