-- Schema 5 (stage 6): the application tracker. One row per application (its record without the event list), one row per event (append-only by the store's own
-- guard, the same one the JSON file had), the tracker settings one key per row. The columns repeat fields of the stored JSON and equal them (application_id = id,
-- job_id = posting.jobId, created_at = createdAt; event_id = id, at = at, type = type); the JSON is the authority and an unfilled column stays NULL.
CREATE TABLE applications (
  application_id TEXT PRIMARY KEY, job_id TEXT, created_at TEXT, record_json TEXT NOT NULL, row_version INTEGER NOT NULL
) STRICT;
CREATE INDEX applications_job ON applications (job_id);

CREATE TABLE application_events (
  application_id TEXT NOT NULL, seq INTEGER NOT NULL, event_id TEXT NOT NULL, at TEXT, type TEXT, event_json TEXT NOT NULL,
  PRIMARY KEY (application_id, seq)
) STRICT;

CREATE TABLE application_settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL) STRICT;
