-- Schema 8 (TD-02, profile and intelligence to the server): the candidate's profile and the intelligence built from it, one row each. Private class: never read by an AI payload builder
-- (a test keeps it so). `body` is the document as JSON text, exactly as the server held it (the existing candidate-profile.json / candidate-intelligence.json at the cutover).
-- `rev` counts the writes of the row (the compare-and-set of the routes). `profile_rev` (intelligence only) is the revision of the profile the intelligence was built for: the two
-- documents are one versioned unit: an intelligence write must name a profile revision that exists, and never an older one than it already holds. `stale` (intelligence only) is 1 after a
-- profile import changed the profile under it ("profile changed, regenerate") and is cleared by an intelligence write built for the current profile revision; it replaces the browser flags.
CREATE TABLE candidate_docs (
  domain TEXT PRIMARY KEY CHECK (domain IN ('profile', 'intelligence')),
  body TEXT NOT NULL,
  rev INTEGER NOT NULL,
  profile_rev INTEGER,
  stale INTEGER NOT NULL DEFAULT 0,
  sha256 TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;
