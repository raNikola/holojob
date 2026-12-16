---
paths:
  - "scripts/request-guard.js"
  - "scripts/read-body.js"
  - "scripts/api-handler.js"
  - "scripts/api/**"
  - "scripts/secret-mask.js"
  - "scripts/secret-paths.js"
  - "scripts/backup-handler.js"
  - "docker-compose.yml"
  - "tests/js/composePorts.test.js"
---

# Request guard (`/api`)

Every `/api` request passes `scripts/request-guard.js` first (`handleApiRoutes` in `api-handler.js`, used by the
production server and the Vite dev middleware): POST / PUT / PATCH need `Content-Type: application/json` (a DELETE only
when it has a body); the binary uploads take their own type (`POST /api/cvs` PDF, `POST /api/backup/import` zip, `POST /api/profile/import/parse-docx` Word);
an `Origin` header must be an allowed origin; wrong type 415, wrong origin or host 403. It is not authentication.

- **Setting:** `HOLOJOB_ALLOWED_ORIGINS` in `.env`, comma separated, scheme optional and ignored, for example
  `https://holojob.void,http://localhost:3073`. With a list, the Origin AND the request's Host (or the proxy's
  `X-Forwarded-Host`) must be on it, which also stops DNS rebinding; reaching the app by another name (a LAN IP) then
  gets 403 until that name is added. With no list, an Origin must equal the request Host (same origin) and Host is not checked.
  A `.env` change needs `podman-compose up -d --force-recreate`.
- **Body limits:** `scripts/read-body.js` is the one reader of `/api` bodies: `MAX_JSON_BODY_BYTES` (1 MB) by default, `MAX_LARGE_BODY_BYTES` (25 MB) for the backup routes and the routes that post the whole job list (`/api/jobs/manual/sync`, `/api/applications/migrate` and its preview); some routes pass a limit of their own (secrets, settings, sources, CV upload, profile import). Past the limit it answers 413 itself.
  If a real backup restore fails with "Request body too large", raise `MAX_LARGE_BODY_BYTES`.
- Credentials are masked in error bodies, SSE errors, ledger reasons and console output by `scripts/secret-mask.js`
  (`sk-`/`AIza` keys, `key=` / `token=` query values, Authorization, `li_at`, long tokens). Backup export and restore use
  one exclusion list, `scripts/secret-paths.js`; a restore with `..` or an absolute path in the archive is refused whole.
- **Authentication (owner decision 2026-12-16, built on branch `auth`; supersedes the 2026-10-29 "no login"):** one account per instance, created only by the owner script `scripts/auth-admin.js` (`podman exec -it holojob node scripts/auth-admin.js create-account | reset-password | revoke-sessions | list-sessions | status`; the password is read from a terminal with echo off). `authGate` (`scripts/auth/gate.js`) runs right after the guard in `handleApiRoutes`: default deny, 4 public routes only (`scripts/auth/access.js`: `GET /api/health`, `GET /api/auth/status`, `POST /api/auth/login`, `POST /api/auth/logout`); every route and settings handler carries `access: 'public'|'private'` and `tests/js/auth/routeAccess.test.js` fails on an unmarked one. Session = opaque token in cookie `__Host-holojob_session` (HttpOnly, Secure always, SameSite=Strict), only its sha256 is stored; 14 days idle, 30 absolute, 10 devices. Passwords: scrypt over an HMAC pepper in `data/secrets/auth.json`; one hash at a time, queue 4, then 503 `busy`. Login throttle per real client address (5) and global (20) per 15 min, in memory. CSRF: a cookie-bearing state-changing request needs `Origin` or `Sec-Fetch-Site: same-origin`. No account: every private route is 401 `setup_required` (locked, not open). Static files: `scripts/static-files.js` serves only inside `dist`; the Vite dev server denies the private `data/*` folders (`PRIVATE_DEV_PATHS`).
- **What the proxy layer must give the app (not built here):** HTTPS to the user; `X-Forwarded-Proto: https`; the real client address (`X-Forwarded-For`, or the header named in `HOLOJOB_CLIENT_IP_HEADER`, e.g. `CF-Connecting-IP`). They are believed only from a peer in `HOLOJOB_TRUSTED_PROXIES` (default: loopback, the container's default gateway and its own addresses; setting it replaces the default). Plain HTTP is accepted only for a direct localhost connection (no forwarded header, Host `localhost`/`127.0.0.1`). **Deploy authentication before a Cloudflare Tunnel exposes the app.** Plan: `docs/plans/auth.md`.
- **Bind:** `docker-compose.yml` publishes `127.0.0.1:3073:5173`, loopback only; other devices go through the reverse
  proxy (Caddy `holojob.void` -> `127.0.0.1:3073`). `tests/js/composePorts.test.js` fails if a port is published on all
  interfaces. Inside the container the app still listens on 0.0.0.0:5173, as podman's forwarding needs.
- Plan, approved decisions and step order (1 network / API protection, 2 AI keys, 3 `li_at`,
  4 AI settings, 5 profile / intelligence / jobs migration, 6 browser AI confirm dialog), with the pre-migration
  checklist: `docs/redesign/BROWSER_STORAGE_POLICY.md`. Browser keys outside its allowlist are not added.
