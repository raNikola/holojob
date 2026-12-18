# SQLite stage 7: remove the live JSON paths

Branch `feature/sqlite-stage7`, from `ai-memory-server-ready`. **Deployed last.**

## Scope (what was built)

Stores the repository records as **master on the real data** (SQLite plan section 16): `job_state` and `ai_ledger`. Their JSON paths are removed.

| Store (flag) | Stage 7 | Why |
|---|---|---|
| `job_state` | removed | cut over on real data, 2026-12-15 |
| `ai_ledger` | removed | cut over on real data, 2026-12-15 |
| `paid_fit3`, `paid_jobops`, `paid_qualification`, `applications`, `application_settings`, `filtered_ads`, `manual_jobs`, `scored_jobs`, `job_history` | **left** | built on temp data, not recorded as run on real data (plan sections 20 to 26); the brief: a store that is not master is left |
| `discovered_jobs`, `runs` | left | the code allows only `json` or `shadow`, never master |
| `candidate_data`, `ad_owner_data`, `ai_memory` | left | their `json` value means "the browser holds it" (item 2) |

The first version of this plan listed all eleven JSON-file stores (scope by the code's allowed flags). It was narrowed during implementation. A switch of all seven remaining gates was tried and reverted: about 320 pytest and 377 Vitest tests seed those stores through their JSON files. The list is `RETIRED` in `python/storage/storage_config.py` and its twin in `scripts/db/storage.js`.

**Open for the owner:** the 2026-12-18 run incident (`docs/DECISIONS.md`, "Run 9815668f67c9") speaks of "the database master" in a way that suggests more stores may have been cut over since the last record. If `data/config/storage.json` shows `sqlite` for any store in the "left" row, say which: each then gets the same treatment.

## What "removed" means, for a store in `RETIRED`

- The access layer has no file read and no file write. `storage.json` keeps accepting `json`: rollback writes it and the previous image reads it.
- A flag that is not `sqlite` while the JSON file exists: refused, naming `store_cutover.py cutover <store> --confirm`. Nothing is read or written.
- A flag that is not `sqlite` with no JSON file (a fresh instance): the database, created on the first write. A read creates nothing.
- `porting` (cutover, export, rollback-check, rollback, verify) keeps reading and writing the JSON files.

## Deploy step

`store_cutover.py cutover-retired --confirm`: brings every retired store to `sqlite` whatever its state (already there: skipped; file present: cut over, after the SQLite version guard; no file: only the flag). No schema migration is added, so the previous image opens the same database.

## Rollback (a flag is no longer a rollback for these two)

1. Stop the server.
2. Check that no `*.pre-cutover` file exists beside `jobs/job-state.json` or `ai/usage-ledger.jsonl`: `rollback` refuses to overwrite one. Move it aside if there is one.
3. `store_cutover.py rollback job_state --confirm`, then `store_cutover.py rollback ai_ledger --confirm`: each exports from the database, verifies, keeps the old file as `.pre-cutover`, puts the export in its place and sets the flag to `json`.
4. Retag the `rollback-<date>` image (created by the owner at deploy) as the current image and start it: `podman-compose up -d --force-recreate --no-build`.

The previous image can also stay on the database: rolling back the image alone (step 4 only) works, because it reads the `sqlite` flag. Steps 2 and 3 are for going back to the JSON files.

## Verification from the database alone

`verify_sqlite.py --database-only`: integrity check, foreign keys, and every master store exported into a private temporary folder, read back and compared. The older form compares with the JSON files, which are stale after a cutover.

## Locks

| Lock | Stage 7 |
|---|---|
| job-state process-local lock (`job-state-store.js`) | removed (one write transaction per change) |
| `ai_gate` `.ledger.lock` | no longer taken for the ledger; stays for `settings.json` and the pricing overrides |
| pipeline run lock (`pipeline_lock`, `isRunBusy`) | not touched (owner) |
| application-store lock, `view_guard` `.view.lock` | stay: their stores are not retired |
| config-file flocks (mutes, watchlist, board health, source settings, signal log) | stay: those files are not database stores |

## Acceptance

`tests/python/test_stage7_retired.py`: a never-cut-over file is refused and untouched; a fresh instance reads without creating a database; no code outside `porting` opens a retired file; rollback-check, rollback and a second cutover work from the database; the deploy step ends on `sqlite` from every flag state; the database-only check passes. JS: `jobStateStore.test.js`.

## Also fixed on the way

- The full-state backup carried the frozen `job-state.json` instead of the database's state.
- Seven owner measurement scripts still read the frozen `job-state.json`; the scratch ATS pilot copied the frozen ledger.

## Questions for the owner

Only the one under Scope.
