-- Schema 3 (stage 3): the ad text of a history entry in its own table, and the posting key stored beside the entry, so a reader that needs neither the text
-- nor the whole entry (the list of all ads: `copyGroup` is `dedupe_jobs.posting_key` of title, company and the normalised text) can skip the text.
-- Own decision (plan section 18/19); the text is rebuilt into the entry whenever the whole document is composed.
ALTER TABLE job_history ADD COLUMN posting_key TEXT;
CREATE TABLE history_text (job_id TEXT PRIMARY KEY REFERENCES job_history (job_id) ON DELETE CASCADE, description TEXT NOT NULL, text_hash TEXT NOT NULL) STRICT;
