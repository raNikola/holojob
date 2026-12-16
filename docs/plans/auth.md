# Plan: authentication (one account per instance)

Status: plan written (prompt 1) and **amended for implementation (prompt 2)** on 2026-12-16: section 12 holds the owner's answers and the additions; where section 12 and an earlier section differ, section 12 wins and the earlier text is marked. Branch `auth`, from `main`.
Supersedes, when built: "no application login" (redesign/DECISIONS.md 2026-10-29 Q3; DECISIONS.md "Access"; `.claude/rules/request-guard.md`). The request-guard rule already carries the line "authentication is to be built" (owner, 2026-12-16).

Source labels used below: **[owner]** the 2026-12-16 brief; **[job-ops]**, **[jobsync]** a benchmark file read directly under `~/holojob-eval/benchmarks/`; **[OWASP]** the OWASP Cheat Sheet Series / ASVS named in the item; **[NIST]** NIST SP 800-63B; **[repo]** an existing Holojob rule or file; **[own]** my proposal.

## 1. Scope

In: one account per instance, created by an owner-run script; login, logout, session management (list, revoke), change password; server-side protection of every private `/api` route, default deny, with a route-table test; the same data from several devices at once; automated authentication and authorization tests.
Out: public registration, multi-user architecture (no `user_id` on any store), OAuth/SSO, guest mode, roles, admin panel, 2FA, e-mail (so no self-service password reset), and the secure-access layer itself (TLS, exposing DS9). Section 9 lists what this plan needs from that layer.

## 2. What the benchmarks do (read directly)

| Benchmark | What it has | Used here |
|---|---|---|
| job-ops `orchestrator/src/server/app.ts` (`createAuthGuard`, `requiresAuth`, `isPublicReadOnlyRoute`) | One middleware in front of the API, **default deny** for `/api/*` with an explicit short public list (login, logout, setup, bootstrap-status, SSO start/callback); SPA and static stay public; 401 when no account exists yet ("Initial setup is required") | Same shape: allow-list in one file, everything else 401, no account = 401 `setup_required`. **Deviation:** it has a `JOBOPS_TEST_AUTH_BYPASS` env switch; we have **no bypass of any kind** (tests log in for real). |
| job-ops `auth/password.ts` | `scrypt` from `node:crypto`, random 16-byte salt, 64-byte key, `timingSafeEqual`; refuses an empty hash | Same primitive (no new dependency, standing rule 10). **Deviation:** it uses Node's default `N=16384`, below the OWASP minimum; we use `N=2^17, r=8, p=1` and store the parameters with the hash. |
| job-ops `auth/jwt.ts`, `repositories/auth-sessions` | Signed JWT with a `jti`, a persisted `auth_sessions` row checked on each request so a token can be **revoked**; signing secret in `<data>/jwt-secret`, mode 600, created with `wx` | Server-side revocable sessions in a table, secret material in a 600 file. **Deviation:** we do not use JWT at all: an opaque random token whose hash is in the table is revocable by construction and needs no signing key. The client keeps the token in `sessionStorage` there; we use an HttpOnly cookie so script cannot read it. |
| jobsync `src/auth.ts`, `auth.config.ts`, `proxy.ts` | NextAuth credentials provider, `bcryptjs` cost 10, password minimum 6, `authorized()` callback denying `/api` and `/dashboard` when not logged in; signup is public; a fixed 1 s delay on a login attempt | Confirms default deny on `/api`. **Rejected:** the 6-character minimum, bcrypt cost 10, public signup, a flat sleep as the only brute-force defence. |
| jobsync `src/lib/mcp/auth.ts`, `tokens.ts` | Bearer tokens stored only as a **hash**, with expiry and scopes | Only the hashed-token-at-rest idea (our session token). No bearer tokens for scripts are built (section 6). |
| CareerPulse, ApplyPack, career-ops, jobapply | No login or session code for their own API (career-ops/applypack only *detect* third-party login walls) | Nothing to copy. |

Everything else (cookie flags, CSRF, session lifetime, rate limiting, password policy, logging) follows the OWASP sheets named in the items.

## 3. What the code looks like today (checked)

- One entry: `handleApiRoutes` (`scripts/api-handler.js`): request guard, then `SETTINGS_HANDLERS` (8 handlers that decide for themselves), then the ordered `API_ROUTES` table (first match that answers wins). The production server (`scripts/local-server.js`) and the Vite dev middleware both call it and nothing else. Static files and the SPA fallback are served outside `/api`.
- Route entries and settings handlers carry **no access mark**; `tests/js/apiRouteTable.test.js` / `apiRouteInventory.test.js` pin ids, methods and order only. Several entries match every URL (the store handlers), so access cannot be read from the route that eventually answers.
- Request guard (`scripts/request-guard.js`): Content-Type, Origin, Host. Not authentication (its own header says so).
- Database: `node:sqlite`, migrations `db/migrations/NNNN_name.sql` run by both runtimes with the same checksums (`scripts/db/migrate.js`, `python/storage/migrate.py`); `STRICT` tables; every table classified in `python/storage/data_classes.py`; the last is `0008_candidate_docs.sql`. No per-table registry other than `data_classes.py` exists (`db_writers`, `sqlite-guard.js`, `isolation.js` list runtimes and locks, not tables).
- Backups, checked in `scripts/backup-handler.js`: the zip walks a fixed allow-list of folders (`profile`, `intelligence`, `jobs`, `resumes`, `outreach`, `audits`, `cache`, `applications`, `analytics`) and writes the master stores through their readers; `data/db`, `data/secrets`, `data/config`, `data/ai` and `data/backups` are not in it, and `secret-paths.js` refuses secret-looking names on export and restore. So the database file and the auth tables are **not exported**. Two other places do hold the whole database: the verified snapshots `python/storage/snapshot.py` (`VACUUM INTO`, before a Recalculate, last 3) under `data/backups`, and the owner-run `python/storage/restore.py`, which replaces the live database wholesale. Both stay on DS9, but a restore would **roll back** the account and the sessions (an old password, a revoked session alive again): handled in A1b.
- Secrets: `data/secrets/` (700/600, `scripts/secret-store.js`), excluded from backup/restore by `scripts/secret-paths.js`; tests redirect it with `HOLOJOB_SECRETS_DIR`.
- Internal callers (grep of `scripts/`, `python/`, `tools/`): **no Python or script calls the local HTTP server**. The scheduler (`schedule-service.js`) runs in the server process; runs are child processes started by `run-*.js` and read files/DB directly. The only HTTP-to-self callers are the browser SPA (33 files call `fetch('/api/...')`; one reads an SSE stream via POST) and `scripts/check-view-recovery.js`, which starts its own server. `docker-compose.yml` has no healthcheck; the SPA probes `GET /api/pipeline/health` before it renders.
- Port: `127.0.0.1:3073:5173`, Caddy `holojob.void` in front; `HOLOJOB_ALLOWED_ORIGINS` names the hosts.

## 4. Design

### 4.1 Tables: migration `db/migrations/0009_auth.sql` (STRICT, header comment in the 0008 style)

```
accounts   (id INTEGER PRIMARY KEY CHECK (id = 1),            -- one account per instance, enforced by the database [owner]
            username TEXT NOT NULL,                            -- NFC-normalised, case-folded for comparison
            password_hash TEXT NOT NULL,                       -- 'scrypt$N$r$p$<salt b64url>$<key b64url>' (parameters travel with the hash)
            password_changed_at TEXT NOT NULL, created_at TEXT NOT NULL)
sessions   (id INTEGER PRIMARY KEY,
            token_hash TEXT NOT NULL UNIQUE,                   -- sha256 hex of the cookie value; the value itself is never stored
            created_at TEXT NOT NULL, last_seen_at TEXT NOT NULL,
            idle_expires_at TEXT NOT NULL, expires_at TEXT NOT NULL,   -- sliding and absolute
            revoked_at TEXT, revoked_reason TEXT,              -- 'logout' | 'password_changed' | 'revoked' | 'all'
            device TEXT NOT NULL)                              -- "Firefox on Linux", derived and truncated to 60 chars; no IP, no raw user agent
auth_events(id INTEGER PRIMARY KEY, at TEXT NOT NULL,
            kind TEXT NOT NULL CHECK (kind IN ('account_created','login_ok','login_failed','logout','password_changed','sessions_revoked','password_reset')),
            session_id INTEGER)                                -- no credentials, no IP; kept to the last 500 rows
```
`accounts` has no `user_id` anywhere else: no store gets an owner column (multi-user is out, [owner]). Data classes: `accounts`, `sessions`, `auth_events` are `private` (a session row proves who the owner is); added to `data_classes.py`. No JSON twin and no `storage.json` flag: auth state exists only in the database, and if the database cannot be opened the gate **fails closed** (503 for private routes; the public ones answer). [own; fail-closed: OWASP Authentication CS]

### 4.2 Passwords
- `scrypt` N=2^17, r=8, p=1, 16-byte random salt, 32-byte key, `maxmem` raised for 128 MiB, `timingSafeEqual`. [OWASP Password Storage CS; job-ops `password.ts` for the primitive]
- **Pepper:** the NFKC-normalised password is first run through `HMAC-SHA256(pepper, password)` and that is what scrypt hashes. The pepper is 32 random bytes in `data/secrets/auth.json` (section 7). A copy of the database, a snapshot or a restore point is then useless for offline guessing without the file. [OWASP Password Storage CS, "peppering"]
- Hashing/verifying runs on Node's thread pool (async `scrypt`), one at a time (a semaphore): a flood of logins cannot take 128 MiB each at once. [own]
- Policy: NFKC-normalise, 12 to 128 characters, no composition rules, not equal to the username, not on a small built-in list of the most common passwords; no periodic expiry. [NIST 800-63B 5.1.1; OWASP ASVS V2.1]
- Unknown account and wrong password cost the same: a dummy hash is verified when the username does not exist, and the answer is one generic message. [OWASP Authentication CS]
- Stored hashes with parameters below the floor are accepted for verification and rehashed to the floor on the next successful login. [own]

### 4.3 Sessions
- Login creates a fresh 32-byte random token (`crypto.randomBytes`); the cookie holds the token, the table holds `sha256(token)`. Any prior cookie is ignored (no fixation). [OWASP Session Management CS]
- Cookie `__Host-holojob_session`: `HttpOnly; Secure; SameSite=Strict; Path=/`, always `Secure` (section 12.1), no `Domain`; `Max-Age` equals the absolute lifetime. No token in a URL, a body, a log or a `localStorage` key. [OWASP Session Management CS]
- Lifetime: idle 14 days, absolute 30 days (question 1); `last_seen_at` / `idle_expires_at` are refreshed at most once a minute so a read does not write to the database on every request. Expired and revoked rows are deleted by a sweep at start and daily. [own]
- Several devices at once: each login is its own row; at most 10 active sessions, the oldest is revoked on the eleventh. Nothing in the data layer is per device: every device reads the same profile, jobs and applications, [owner] "the same data from different devices" is already true and is proven by a test (section 8).
- Logout revokes the row and clears the cookie. Password change revokes **every other** session and rotates the current token. Owner script `revoke-sessions` revokes all. [OWASP Session Management CS]
- Every `/api` answer carries `Cache-Control: no-store`; the SPA shell and static files get `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY` (login clickjacking). A Content-Security-Policy is **not** part of this plan (the build uses inline styles; a separate task). [OWASP HTTP Headers CS]

### 4.4 Brute force
Per real client address (5) and globally (20): after 5 failures in 15 minutes the next attempts are answered 429 with `Retry-After`, doubling from 30 s to a 15 minute cap; a success clears the counter. Counters are in memory (a restart clears them: the cost of an attacker restarting the server is nil, and the owner script `unlock` exists anyway). The global counter cannot lock the owner out of an **existing** session; only new logins wait. The source address is the real client address as defined in section 12.1 (never a proxy's), so one client cannot lock out the others and all clients do not look like one. [OWASP Authentication CS: throttling; own]

### 4.5 CSRF
Cookie is `SameSite=Strict`, JSON-only bodies force a preflight, and the existing Origin/Host guard stays first. New: a state-changing request that **carries a session cookie** must also carry an allowed `Origin` or `Sec-Fetch-Site: same-origin`; otherwise 403. Requests without a cookie keep today's rules (and are 401 anyway). No separate CSRF token. [OWASP CSRF Prevention CS: SameSite, Origin verification, custom content type]

### 4.6 The gate (default deny)
- New module `scripts/auth/gate.js`, called in `handleApiRoutes` **right after the request guard and before `SETTINGS_HANDLERS`**. It reads `req.method` and the path (query removed), looks them up in `PUBLIC_ROUTES` (exact method + exact path; no prefix, no regex, no trailing slash, no case folding, so every odd spelling falls through to "deny"). Not on the list: the cookie must resolve to a live session, else 401 `{ error: 'auth_required' }` (or `setup_required` while no account exists). One place decides; the handlers behind it never see an unauthenticated request. [job-ops `createAuthGuard`; OWASP ASVS V4.1 "trusted enforcement point, deny by default"]
- Public list (final, four entries):
  `GET /api/health` (new, `{ ok: true }` only, the health check and the SPA's availability probe), `GET /api/auth/status` (`{ setup: bool, authenticated: bool }`, nothing else, no username), `POST /api/auth/login`, `POST /api/auth/logout` (idempotent, clears the cookie, works without a session), and nothing more. `GET /api/pipeline/health` stays but becomes private (it names file paths).
- Everything else, including `/api/config`, the demo bootstrap (outside demo mode it serves the owner's files), every SSE stream and every store handler, is private. Demo mode does **not** bypass the gate. [own]
- Private routes need no further check beyond a valid session (single account, no roles, [owner]). The session is attached to the request (`req.auth = { sessionId }`) so `GET /api/auth/session`, change password and revoke know "this device".
- Marks: every entry of `API_ROUTES` and `SETTINGS_HANDLERS` gets `access: 'public' | 'private'`. Unmarked fails the route-table test; a `public` mark must equal membership of `PUBLIC_ROUTES` (both ways); a `public` entry with `prefix`, `regex` or no pattern (matches many URLs) is refused. A route added without a mark, or marked public without being in the list, fails the build. [owner]
- A long SSE stream authenticated at its start is not cut when the session is revoked later; it ends with its run. Documented, accepted. [own]

### 4.7 Routes (new `scripts/api/routes/auth.js`, one `authRoutes` group, ids `auth.*`)
`GET /api/auth/status` (public), `POST /api/auth/login` `{ username, password }` (public), `POST /api/auth/logout` (public), `GET /api/auth/session` (private: this session, the other sessions with device, created, last seen, the last 20 events), `POST /api/auth/password` `{ current, next }`, `POST /api/auth/sessions/revoke` `{ id }` or `{ others: true }`. No route creates an account or resets a password: that is the script only. Answers never contain a hash or a token; error bodies never echo the request.

### 4.8 Owner script `scripts/auth-admin.js` (Node, because the server verifies with the same code)
Commands: `create-account` (refuses when an account exists), `reset-password`, `revoke-sessions`, `list-sessions`, `status` (counts only). The password is read from the terminal with echo off, twice, **never from argv, an environment variable, a pipe by default or a file**; it is never printed or logged. It writes through the same auth store module (migrations applied first), file/DB modes as the repo helpers (`.claude/rules/private-file-modes.md`), data folder from `HOLOJOB_DATA_DIR` or `data/` via `scripts/data-dir.js`. Run: `podman exec -it holojob node scripts/auth-admin.js create-account` (the container keeps serving; the script waits on the DB lock like any writer). The owner runs it; I never run it against the real `data/`.

### 4.9 The SPA when unauthenticated
- Before the first render the app calls `GET /api/auth/status` (public). `setup: true` shows a static "No account yet: run `create-account` on the server" page with the exact command. `authenticated: false` renders **only** `LoginScreen`: no other component mounts, so no private fetch is made, no profile is read from the browser cache and nothing private is painted. `authenticated: true` continues as today (the existing `probeApiAvailability` then uses `/api/health`).
- 401 handling in one place: a small wrapper installed once at start (`src/modules/auth/authFetch.js`, replaces `globalThis.fetch` for same-origin `/api/` URLs only) which, on a 401 `auth_required`, drops the app to the login screen, keeps the user's place (the hash route) and shows "Session ended, sign in again". The 33 call sites are **not** edited. A 401 from `/api/auth/login` is a wrong password, not a session end. [own]
- Logout and "session ended" clear the disposable browser read caches (the existing clear-all-storage helper used after TD-02) so a shared browser keeps nothing private; the login form is not remembered by us (`autocomplete="username"` / `current-password` so a password manager works).
- Settings gets a **Security** section: this device, other sessions with Revoke, "Sign out other devices", change-password form, the recent events. Built per `docs/design-system` and `.claude/rules/settings-screen.md`; English text; no new dependency. [repo]

## 5. Sub-tasks (prompt 2 executes in this order; one commit each; each fixed until its checks are green)

| # | Sub-task | Acceptance check |
|---|---|---|
| A1 | Migration `0009_auth.sql`, `data_classes.py` entries, `scripts/auth/store.js` (accounts, sessions, events; the only module touching these tables), and the pepper in `data/secrets/auth.json` through `secret-store.js` (new accessor there; the only writer of that folder stays the only writer). | Migration applies from 0008 and from empty in Node and Python with equal checksums; `test_storage_data_classes` passes with the three tables classified `private`; a second `INSERT INTO accounts` (id 2) fails; store functions unit-tested on a temp data dir; pepper file created 600 in a 700 folder under `HOLOJOB_SECRETS_DIR`; an existing account with a missing pepper makes the gate answer 503, never a silent new pepper. |
| A1b | `restore.py` keeps the live auth state: after the snapshot copy is verified and before it is renamed into place, `accounts` is copied from the live database into the copy and `sessions` is emptied (all devices sign in again); a snapshot taken before 0009 is migrated first. `snapshot.py` is unchanged (snapshots stay on DS9 under `data/backups`). | pytest on a synthetic data dir: restore an older snapshot over a live database with a changed password and a revoked session: the new password still works, the revoked session stays revoked, all sessions are gone, row counts of every other table equal the snapshot's. |
| A2 | `scripts/auth/password.js`: scrypt hash/verify, policy, dummy-hash path, concurrency limit. | Default parameters are at or above N=2^17, r=8, p=1 (asserted); round trip; wrong password, empty hash and malformed hash all refuse; policy rejects 11 characters, the username, a listed password; verify time for unknown and known user within a factor (no user enumeration by timing, loose bound). |
| A3 | `scripts/auth/session.js` and `cookie.js`: create, resolve, slide, rotate, revoke, sweep, device label, cookie build/parse. | Table holds only `sha256(token)` (a DB dump contains no usable token); expiry, idle expiry, revoke and the 10-session cap behave; cookie flags exact (`HttpOnly`, `SameSite=Strict`, `Secure` only when HTTPS or forced); a token that was never issued, a truncated one and one with another case are refused. |
| A4 | `scripts/auth/throttle.js`. | 5 failures then 429 with `Retry-After`; backoff doubles to the cap; success clears; a held session keeps working during a lockout; a restart clears the in-memory counters (no `unlock` command: another process cannot clear them). |
| A5 | `scripts/auth/gate.js`, `PUBLIC_ROUTES`, `access` marks on every route and settings handler, gate wired into `handleApiRoutes`, `GET /api/health`, `no-store`, security headers, cookie-bearing CSRF rule. | Route-table test below is green; `apiRouteInventory` / `apiRouteTable` still pass with sessions injected (they log in through the real route, no bypass); an unauthenticated request to every table entry answers 401 and the stub handler log stays empty. |
| A6 | `routes/auth.js` (section 4.7). | Login ok / wrong password / unknown user give the same status and body; login sets the cookie, logout clears and revokes, password change revokes the others and keeps this one, wrong `current` refused and counted by the throttle; responses contain no hash or token. |
| A7 | `scripts/auth-admin.js`. | On a synthetic data dir: `create-account` makes the account, a second one is refused, `reset-password` revokes all sessions, `status` prints counts only; the password never appears in argv, environment, stdout, stderr or any file under the data dir except as the hash (a test greps the dir). |
| A8 | SPA: auth gate, `LoginScreen`, `authFetch`, setup page, logout, Settings > Security, cache clearing. | DOM tests: unauthenticated renders only the login screen and makes no private request; a 401 mid-session returns to login and keeps the route; login then shows the app; logout clears the browser read caches; wrong password shows one generic error; the Security section revokes another session. |
| A9 | Masking, logs and privacy: `secret-mask.js` learns the session cookie, `Cookie` / `Set-Cookie` / `Authorization` values and `password` / `current` / `next` fields; request bodies of `/api/auth/*` are never logged; `.claude/rules/privacy-inventory.md` lists what auth stores and that it sends nothing out. | A test posts a password and a cookie through the handler with logging captured and finds neither; no AI payload builder imports `scripts/auth/*` (same style as `candidatePrivacy.test.js`); the backup export (zip) contains no auth table, token or pepper, and a restore of a zip never writes `data/secrets` or `data/db`. |
| A10 | Docs: `docs/ROADMAP.md`, `docs/DECISIONS.md` (supersede 2026-10-29 with the new access decision and every decision of section 10), `.claude/rules/request-guard.md` (remove the "no login" paragraph, describe the gate), `docs/ARCHITECTURE.md`, `.claude/rules/container.md` (deploy order), `docs/redesign/DECISIONS.md` pointer, `CHANGELOG.md`. | Greps for "no application login" find only the dated historical entries; the docs state the public list. |
| A11 | Owner command chain (standing rules 8): executed first on a synthetic data directory, then handed over as one flat fish block: stop, `env HOLOJOB_DATA_DIR=/srv/holojob/data ...` migration, up, then `podman exec -it holojob node scripts/auth-admin.js create-account`. | The same chain passes on the synthetic directory end to end; the compose file is read, not run. |

Full tier (`sh scripts/test-tier.sh full`, mutation check of the gate, `data/` fingerprint) runs once when the feature is complete, before the owner pushes, per CLAUDE.md "Testing and commit policy". Per-commit: targeted Vitest/pytest plus lint.

## 6. Internal callers, health checks, static assets

| Caller | Today | Under the gate |
|---|---|---|
| Scheduled runs (`schedule-service.js`) | In-process timer, no HTTP | Untouched. No token needed. |
| `measure-list-route.js`, `measure-list-click.mjs/.sh` | Import `job-list.js` and call the list handler directly (no HTTP, below the gate) | Untouched. |
| `measure-node-busy.mjs` | Starts its own `http` server on a free port (`/health` answers `ok`) and spawns Python | Untouched; it never touches `local-server.js`. |
| Python outbound HTTP (`urllib`/`requests` in `python/job_discovery`, `python/calibration`) | Job boards and providers on the internet, never the local server | Untouched. A sweep of `scripts/*.py`, `*.mjs`, `*.sh`, `*.js`, `tools/` and `python/` for `5173|3073|localhost|holojob.void` finds only `request-guard.js` (comments, parser) and `local-server.js` (the listen log). |
| `run-*.js` children, Python scripts, `measure_*` | Read files / DB directly; none call `localhost:5173` | Untouched. If a future script needs the HTTP API it logs in like any client; **no internal bearer token, no localhost exemption, no IP allow-list is built** (a localhost exemption would let anything on DS9, or anything behind the proxy that appears as loopback, skip login). [own] |
| Health check | `GET /api/pipeline/health` by the SPA; none in compose | `GET /api/health` public, returns `{ ok: true }` only; the old route is private. A compose healthcheck may use the new one later (owner's container decision). |
| Static assets, SPA fallback, `index.html` | Served outside `/api` | Stay public: the built bundle holds no private data, and a test asserts the static handler serves nothing outside `dist`. Private data exists only behind `/api`. |
| Vite dev middleware | Same `handleApiRoutes` | Same gate; the developer creates a dev account in a dev data dir. |
| `scripts/check-view-recovery.js` | Starts its own server | Gets a session through the real login on a temp data dir, or is switched to call handlers directly. |

## 7. Secret material and the data folder
- **`data/secrets/auth.json`** (`{ pepper, setAt }`, directory 700, file 600, written only by `scripts/secret-store.js`, created with `wx` by `create-account`, never logged, masked by exact value in `secret-mask.js`): the password pepper (section 4.2). It lives there because that folder is already on the one exclusion list for the backup zip and the zip restore (`secret-paths.js`), so it can never travel in a backup or be replaced by one, and it is physically apart from the database it protects. [owner hint; OWASP Password Storage CS; repo `secret-store.js`]
- **Why a pepper at all** (my earlier draft said none): the database file and its snapshots are copied by the owner's tools (snapshots, `pre-restore` files); with the pepper in a separate excluded folder, a stray copy of any of them cannot be attacked offline. Lost pepper costs nothing permanent: `reset-password` creates a new pepper and a new password. A missing pepper file with an existing account is an error (the gate answers 503), never a silent regeneration.
- No signing key is needed (opaque sessions). Session tokens are stored as plain `sha256` (256 random bits need no key). The password hash and session hashes live in the database (`data/db/`, existing modes), never in `.env`.
- **Backups and restores:** the zip export does not contain the database or `data/secrets` (checked in `backup-handler.js`); a test asserts the auth tables, the hash and the pepper never appear in it. The database restore (`restore.py`) keeps the live account and ends all sessions (A1b), so a restore can neither bring back an old password nor revive a revoked session. Database snapshots under `data/backups` contain the hash but stay on DS9, same trust as the live file. [repo `secret-paths.js`, `restore.py`; own]
- No session, hash or password in `.env`, logs, ledger rows, the Activity screen, AI payloads or error bodies. [repo CLAUDE.md Privacy]

## 8. Test plan
All Vitest on a temp data folder (the existing per-test `HOLOJOB_DATA_DIR` and the real-data guard apply; none reads or writes `/srv/holojob/data`, none touches the real `data/secrets`); scrypt in tests uses the same production parameters on a handful of calls (about 0.3 s each) or an explicit reduced-cost argument that only the hashing unit test can pass, never an environment switch; pytest only for the migration twin and data classes.
- **Route-table access test (the one that fails when a route is added unmarked):** for every entry of `API_ROUTES` and `SETTINGS_HANDLERS`: `access` present and one of the two values; `public` iff its method+path is in `PUBLIC_ROUTES`; every `PUBLIC_ROUTES` item matches exactly one entry; no public entry with a prefix/regex/catch-all pattern; the list has exactly the five agreed entries, so widening it is a visible diff.
- **Authorization matrix:** for each table entry, a sample request without a cookie, with a garbage cookie, with an expired, a revoked and a rotated-away token answers 401 and the handler behind it is never called (stub log empty); with a valid session the request reaches the handler. Path-trick variants (`/api//config`, `/API/config`, `/api/auth/login/`, `/api/auth/login%2f`, `/api/auth/status?x`, `HEAD`, `OPTIONS`) never reach a private handler without a session.
- **Authentication:** login ok / wrong / unknown identical; cookie flags; no account gives `setup_required`; throttle and backoff; logout; password change (current required, others revoked, this one rotated, old password refused afterwards); password policy; session cap; idle and absolute expiry with an injected clock.
- **Multi-device:** two logins are two sessions; both read the same candidate document and the same jobs list; revoking one leaves the other; password change signs out the other.
- **CSRF:** a state-changing request with a cookie and a foreign Origin, or with no Origin and no `Sec-Fetch-Site`, is 403.
- **Privacy / leakage:** passwords, tokens, cookies and hashes never appear in any response, captured console/log output, ledger, error body or the data dir except the stored hash; `scripts/auth/*` imported by no AI/redaction module; backup export has no auth table.
- **Script:** `auth-admin.js` as in A7, run on a synthetic directory.
- **SPA:** the DOM tests of A8.
- **Mutation check (full tier only):** removing the gate call, flipping a mark, or adding a path to `PUBLIC_ROUTES` makes at least one test fail.
- No Playwright and no browser test (standing decision, DECISIONS.md "Testing responsibilities"); the owner checks the visual result.

## 9. What this plan needs from the secure-access layer (not built here)
1. TLS terminated in front of the app (Caddy or the tailnet), so a password and a session cookie never cross a network in clear.
2. The proxy sends `X-Forwarded-Proto: https` and `X-Forwarded-Host`, and keeps `HOLOJOB_ALLOWED_ORIGINS` = the public host names (existing guard).
3. `Strict-Transport-Security` set at the proxy once the hostname is final; no HTTP to HTTPS downgrade path.
4. Port 3073 stays bound to loopback (`composePorts.test.js`); nothing may publish 5173 directly.
5. The proxy must not add its own authentication on `/api` (it would swallow our 401s) and must pass `Cookie`, `Set-Cookie` and `Cache-Control` unchanged.
6. Optional: a coarse proxy-level rate limit on `/api/auth/login`; ours is the backstop, not a replacement.
Plain HTTP is refused for login except a direct localhost connection (section 12.1); there is no LAN-over-HTTP mode.

## 10. Decisions I will take myself

| # | Decision | Reason | Source |
|---|---|---|---|
| D1 | Opaque random session tokens in an HttpOnly `SameSite=Strict` cookie, hash at rest, server-side revocation; no JWT, no signing key. | Revocable by construction, no key to protect, script cannot read the token. | OWASP Session Management CS; job-ops `jwt.ts` (revocable sessions) |
| D2 | `scrypt` N=2^17, r=8, p=1 from `node:crypto`, PHC-like string with parameters, rehash on login when below floor. | No new dependency (rule 10); OWASP minimum; benchmark primitive. | OWASP Password Storage CS; job-ops `password.ts` (deviation: stronger parameters) |
| D3 | Default deny in one gate before the settings handlers, five-entry exact public list, `access` mark on every route enforced by a test. | One enforcement point; unmarked routes cannot ship. | [owner]; job-ops `createAuthGuard`; OWASP ASVS V4.1 |
| D4 | No bypass of any kind: no test switch, no localhost exemption, no internal token, no dev flag, demo mode included. | A bypass is the first thing an attacker looks for; tests log in for real. | OWASP ASVS V4; own (deviation from job-ops `JOBOPS_TEST_AUTH_BYPASS`) |
| D5 | Auth state only in the database, in `0009_auth.sql`, no JSON twin and no `storage.json` flag; unreadable database fails closed. Rollback is redeploying the previous image, not a switch. | A flag that turns login off is the same hole as a bypass; one source of truth. | own; repo migration style |
| D6 | Order of rollout: deploy, then `create-account`; until then every private route is 401 `setup_required` and the SPA shows the command. | The owner can never be locked out by the order, only waits one command. | job-ops (`Initial setup is required`) |
| D7 | Password policy 12 to 128 characters, NFKC, no composition rules, built-in common list, no expiry. | Current guidance; a single owner chooses a long passphrase. | NIST 800-63B 5.1.1; ASVS V2.1 |
| D8 | Brute force: per-client-address counter (5) and a global counter (20), per 15 minutes then 429 with doubling backoff capped at 15 minutes; in memory; existing sessions unaffected. | Stops online guessing without letting a stranger lock the owner out of an open session. | OWASP Authentication CS |
| D9 | CSRF by SameSite=Strict, JSON-only bodies, the existing Origin guard, and an Origin/`Sec-Fetch-Site` requirement on cookie-bearing writes; no token. | Layered and already mostly present. | OWASP CSRF Prevention CS |
| D10 | Max 10 concurrent sessions (oldest revoked); no IP stored, device label only. | Bounded table; privacy; enough for phone, laptop, tablet. | own; repo Privacy rules |
| D11 | One wrapper over `fetch` for same-origin `/api/` returns the app to login on a 401; the 33 call sites stay untouched. | Smallest change, one place to test. | own |
| D12 | Every `/api` answer `Cache-Control: no-store`; static and SPA get nosniff, no-referrer, `X-Frame-Options: DENY`; no CSP in this plan. | Private data not cached on shared devices; clickjacking of the login. CSP needs a build change of its own. | OWASP HTTP Headers CS |
| D13 | Owner script is Node, prompts with echo off, never argv/env/file; run by `podman exec -it`; the container keeps serving. | The server verifies with the same code; no secret on a command line. | OWASP ASVS V2; repo owner-runs-commands rule |
| D14 | `GET /api/pipeline/health` becomes private; new minimal public `GET /api/health`. | The old answer names file paths. | own |
| D15 | Logout is public and idempotent; password change and session revocation are private. | A dead cookie must still be able to clear itself. | own |
| D16 | Sessions are checked when a request (or an SSE stream) starts; a running stream is not cut by a later revoke. | Runs are paid steps and must not half-stop; accepted and documented. | own |
| D17 | A forgotten password is reset only by `reset-password` on DS9 (revokes all sessions, makes a new pepper if needed); there is no e-mail and no self-service reset. | No e-mail infrastructure; shell access on DS9 is the owner's existing trust root; follows from "account created by a script". | [owner] |
| D18 | Password pepper in `data/secrets/auth.json` (HMAC before scrypt); restore keeps the live account and clears sessions. | Separates the hash from every copy of the database; secrets folder is already excluded from backup and zip restore; a restore must not roll back credentials. | OWASP Password Storage CS; owner hint; repo `secret-paths.js`, `restore.py` |

## 11. Questions only the owner can answer (answered, see section 12)
Each has my default; prompt 2 uses the default if you do not change it.

1. **How long may a device stay signed in?** Default: a phone or laptop stays signed in until 14 days without use, and never longer than 30 days; you can end any device from Settings > Security. Shorter is safer, longer is more convenient.
2. **Plain HTTP on the home network.** Until the secure-access layer exists, opening `http://localhost:3073` or a LAN address works but the cookie is not marked Secure and could be seen by someone on that network. Default: allowed, with the cookie `Secure` only when the page is served over HTTPS. Alternative: refuse login over plain HTTP except from `localhost` (safer, but a LAN IP then does not work).
3. **Second factor (TOTP).** Not in scope and not in this plan. Do you want it planned as the next step before DS9 is exposed outside the home network? Default: no, decide when the exposure decision is made.

## 12. Owner answers and additions (prompt 2, 2026-12-16)

Answers to section 11 (final): session **14 days idle, 30 days at most**; **HTTPS mandatory**, the cookie always `Secure`, plain HTTP accepted only for a direct localhost connection (development and tests); **no second factor**. Deployment: Caddy locally, Cloudflare Tunnel live. Section 4.3 lifetimes and the cookie flags above are therefore final.

### 12.1 HTTPS, trusted proxy, real client address (replaces question 2's default and the "XFP when proxy sets it" wording)
- **Trusted proxy** = the socket peer address matches `HOLOJOB_TRUSTED_PROXIES` (comma list of IPs/CIDRs; default `127.0.0.0/8,::1`). Forwarded headers (`X-Forwarded-Proto`, `X-Forwarded-For`, and the optional `HOLOJOB_CLIENT_IP_HEADER`, for example `CF-Connecting-IP`) are read **only** from a trusted peer; from anyone else they are ignored and the socket address is the client. The owner sets the list to the address the proxy appears as inside the container (a podman port forward shows the gateway, not 127.0.0.1); a wrong list fails closed (login refused with `https_required`, one masked log line naming the peer).
- **Request is secure** when the peer is trusted and a non-empty `X-Forwarded-Proto` has **every** value `https` (a hop that saw plain HTTP makes the whole chain insecure; a client cannot make it "more secure" by adding a value).
- **Direct localhost** (accepted over HTTP): no forwarded header at all, `Host` is `localhost`, `127.0.0.1` or `[::1]`, and the peer is loopback or a trusted proxy (the podman forward to `127.0.0.1:3073`). Everything else over plain HTTP: `POST /api/auth/login` answers 403 `https_required`; a session cookie is never accepted from an insecure, non-direct request (401), so a cookie that leaks onto HTTP is useless.
- **Client address:** if the peer is trusted: the configured header when set and a valid IP; else the right-most `X-Forwarded-For` entry that is not itself a trusted proxy; else the peer. Not trusted: the peer. The login throttle (4.4) and the events use only this address; none is stored in the database (memory only).
- **What the app needs from the HTTPS layer** (replaces nothing in section 9, sharpens it): the proxy sends `X-Forwarded-Proto: https` for tunnel traffic and does not append `http` (Caddy `trusted_proxies` set to the tunnel's address so Caddy keeps the client-facing value); it sends the client address in `X-Forwarded-For` (or `CF-Connecting-IP`); its address is in `HOLOJOB_TRUSTED_PROXIES`; `HOLOJOB_ALLOWED_ORIGINS` has the public host name. The app does not build or check any of that beyond the rules above.

### 12.2 The seven owner checks
1. **Recovery:** covered (D17); built as `auth-admin.js reset-password` (A7).
2. **Revoking other devices:** covered (4.3, 4.7); in Settings "Sign out other devices", and `auth-admin.js revoke-sessions` for when no device is signed in (lost phone, only shell access); `auth-admin.js list-sessions` shows the device labels.
3. **CSRF and login rate limiting:** covered (4.4, 4.5); real client address per 12.1.
4. **Private files outside `/api`: not covered before, added (A5b, D19).** Checked: the production server (`scripts/local-server.js`) serves only the built `dist/` (the image copies `public`, `src` and `data/examples` into the build; `.dockerignore` keeps `data/*` out), and CVs, resumes, documents and exports are all under `/api` (`/api/cvs/:id/file`, `/api/resumes/:a/:b`, `/api/backup/export`, `/api/interviews/*`), so the gate covers them. Two holes remain and are closed: (a) the static resolver compares with `startsWith(DIST)` (a sibling folder `dist-x` would pass) and has no test: moved to `scripts/static-files.js` (resolve inside `dist` by `path.relative`, no dotfiles, no symlink escape, regular files only) with tests including `..`, encoded and absolute spellings; (b) the **Vite dev server** serves any file of the checkout, `data/` included, over HTTP with no gate: `server.fs.deny` lists every private `data/` folder, `.env*` and `claude-config`, and a test reads that list. A test also asserts every non-`/api` response outside `dist` is 404.
5. **No account = locked:** covered (D6); the first account is created only by `auth-admin.js create-account`; no route creates one; with no account every private route is 401 `setup_required`, login included, and the SPA shows the setup page.
6. **Restore keeps the live account, clears sessions:** covered (A1b).
7. **Scrypt memory under concurrent logins: partly covered (semaphore), tightened, added (D20).** One hash at a time (128 MiB), at most 4 waiting; a fifth request is answered 503 `busy` with `Retry-After` **before** any hashing; the throttle check, the body-size limit (4 KB on `/api/auth/*`) and the length limit (128) all run before scrypt, so a locked or oversized request costs no memory; the semaphore queue is per process and a test fires 50 parallel logins and asserts at most one scrypt in flight and a bounded queue.

### 12.3 Added decisions
| # | Decision | Reason | Source |
|---|---|---|---|
| D19 | Static files: one resolver module, `dist` only, no dotfiles, tested; Vite dev `server.fs.deny` for private folders. | The gate protects `/api` only; a file served outside it is a hole. | OWASP ASVS V12 (files); own |
| D20 | Scrypt concurrency 1, queue 4, then 503; checks before hashing. | A login flood must not allocate 128 MiB per request. | OWASP Authentication CS (DoS); own |
| D21 | Trusted proxy by address, forwarded headers only from it; "secure" needs every `X-Forwarded-Proto` value `https`; insecure non-direct requests cannot log in and their cookies are refused. | Owner answer; spoofed headers from a LAN device must not make a request look HTTPS or give a false client address. | owner; OWASP Authentication CS |
| D22 | Cookie name `__Host-holojob_session`, always `Secure` (also for localhost; Chrome and Firefox accept it there). | Owner answer; the prefix binds the cookie to the exact host and HTTPS. | owner; MDN/RFC 6265bis cookie prefixes |
| D23 | Owner commands run the migration with the existing snapshot-first `scripts/migrate_sqlite.py`; Node never migrates. Auth with a database that is not current: private routes 503 `auth_unavailable` (fail closed), public ones answer. | The repo has one migration owner. | repo `scripts/db/connect.js` |

## 13. As built (differences from the plan above)

- Throttle: per real client address 5 failures and global 20 within 15 minutes; no `unlock` command or `unlocked` event (an in-memory throttle cannot be cleared by another process; a restart clears it). `list-sessions` was added to the owner script.
- Public routes: four, not five.
- Static files: every non-`/api` path resolves inside `dist` only (`scripts/static-files.js`); an unknown path gets the SPA's `index.html`, and nothing outside `dist` is reachable (traversal, dotfiles, symlink escape refused). The Vite dev server has a deny list for the private `data/*` folders.
- `GET /api/pipeline/health` is private, so the SPA probes it only after sign-in.
- Trusted proxies default to loopback, the container's default gateway and its own addresses (D-decision of the build, found by running the server in a container: the published port arrives from the forwarder).
- Tests use a secrets folder of their own per test (the vitest secrets folder is shared between test files).
