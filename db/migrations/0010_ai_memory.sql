-- Schema 10 (AI Memory to the server, docs/plans/ai-memory-server.md). `ai_memory` is one row: what the browser AI features learned from their own answers, as JSON text,
-- with `rev` for the compare-and-set of the route. Private class. `server_imports` records that the server has verified at least one one-time browser import of a domain
-- ('candidate' = profile and intelligence, 'ai_memory'): the server cannot know how many browsers there are, so this never means "all browsers".
CREATE TABLE ai_memory (
  id TEXT PRIMARY KEY CHECK (id = 'memory'),
  body TEXT NOT NULL,
  rev INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;
CREATE TABLE server_imports (
  domain TEXT PRIMARY KEY CHECK (domain IN ('candidate', 'ai_memory')),
  first_at TEXT NOT NULL,
  last_at TEXT NOT NULL,
  count INTEGER NOT NULL
) STRICT;
