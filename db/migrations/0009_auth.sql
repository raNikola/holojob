-- Schema 9 (authentication, docs/plans/auth.md): the one account of the instance, its sessions and a short event log. Private class: the account proves who the owner is, a session row is a login.
-- `accounts` holds at most one row (id is pinned to 1 by the CHECK): there is no registration, the owner's script creates it. `password_hash` is 'scrypt$N$r$p$<salt>$<key>' over HMAC-SHA256(pepper, password);
-- the pepper is in data/secrets/auth.json, never in the database. `sessions.token_hash` is the sha256 of the cookie value; the value itself is never stored. `device` is a label such as
-- "Firefox on Linux" (no IP, no raw user agent). `auth_events` keeps the last 500 rows (kind and time only: no credential, no address).
CREATE TABLE accounts (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  username TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  password_changed_at TEXT NOT NULL,
  created_at TEXT NOT NULL
) STRICT;

CREATE TABLE sessions (
  id INTEGER PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  idle_expires_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  revoked_reason TEXT,
  device TEXT NOT NULL
) STRICT;

CREATE TABLE auth_events (
  id INTEGER PRIMARY KEY,
  at TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('account_created', 'login_ok', 'login_failed', 'logout', 'password_changed', 'sessions_revoked', 'password_reset')),
  session_id INTEGER
) STRICT;
