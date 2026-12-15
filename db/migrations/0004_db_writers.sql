-- Schema 4: which SQLite library each kind of writer ran on (the WAL-reset bug, https://sqlite.org/wal.html: 3.7.0 to 3.51.2 unless patched).
-- One row per runtime (python | node), origin (container | host) and library version; written once per process start by connect().
CREATE TABLE db_writers (
  runtime TEXT NOT NULL CHECK (runtime IN ('python', 'node')),
  origin TEXT NOT NULL CHECK (origin IN ('container', 'host')),
  sqlite_version TEXT NOT NULL,
  affected INTEGER NOT NULL CHECK (affected IN (0, 1)),
  first_seen TEXT NOT NULL,
  last_seen TEXT NOT NULL,
  starts INTEGER NOT NULL DEFAULT 1,
  last_process TEXT,
  PRIMARY KEY (runtime, origin, sqlite_version)
) STRICT;
