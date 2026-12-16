-- Schema 6 (stage 4b): what the Jobs list reads of an ad's text and would otherwise work out again at every start. One row per ad text: the clear-remote phrase
-- (`findClearRemote`, src/modules/jobs/workAuthorization.js, the only definition) found in the text with this hash, by the derivation `version` (a hash of that
-- function's patterns, so a changed rule makes every row stale at once). Written by the Node server on first use, never by Python. No foreign key on purpose: a store
-- replace deletes and re-inserts `job_text`, and a cascade would throw every phrase away at each scoring write; a row whose hash no longer matches is simply not used.
-- `odd`: the text holds a character whose JavaScript lower case is ASCII (U+0130, U+212A), so SQL's ASCII `lower()` cannot judge a Search term on it alone.
-- Candidate-independent (the ad's text alone): data class "analysis".
CREATE TABLE job_text_derived (
  job_id TEXT PRIMARY KEY, text_hash TEXT NOT NULL, version TEXT NOT NULL, clear_remote TEXT, odd INTEGER NOT NULL DEFAULT 0 CHECK (odd IN (0,1))
) STRICT;
