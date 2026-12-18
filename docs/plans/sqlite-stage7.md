# SQLite stage 7: remove the live JSON paths

Branch `feature/sqlite-stage7`, from `ai-memory-server-ready`. **Deployed last.** Written before the implementation (owner brief 2026-12-18, item 3).

## Scope (by the code's flag semantics)

| Store (flag) | JSON source | Stage 7 |
|---|---|---|
| `job_state` | `jobs/job-state.json` | remove; recorded as cut over on real data |
| `ai_ledger` | `ai/usage-ledger.jsonl` | remove; recorded as cut over on real data |
| `paid_fit3`, `paid_jobops`, `paid_qualification` | `cache/*.json` | remove (with the journal file path) |
| `applications`, `application_settings` | `applications/*.json` | remove |
| `filtered_ads`, `manual_jobs`, `scored_jobs`, `job_history` | `jobs/*.json` | remove |
| `discovered_jobs`, `runs` | | **left**: the code allows them only `json` or `shadow`, never master |
| `candidate_data`, `ad_owner_data`, `ai_memory` | | **left**: their `json` value means "the browser holds it" (item 2) |
| a `--jobs FILE` / `--ledger` scratch path | | plain files, as today |

The progress of each store is the list `RETIRED` in `python/storage/storage_config.py` and its twin in `scripts/db/storage.js`: **a store not listed there still has both paths.**

## What "removed" means, for a store in `RETIRED`

- The access layer has no file read and no file write. `storage.json` keeps accepting `json`: rollback writes it and the previous image reads it.
- A flag that is not `sqlite` while the JSON file exists: **refused**, naming `store_cutover.py cutover <store> --confirm`. Nothing is read or written.
- A flag that is not `sqlite` with no JSON file (a fresh instance): the database, created when missing.
- `porting` (cutover, export, rollback-check, rollback, verify) keeps reading and writing the JSON files.

## Deploy precondition

Every store above that is not yet `sqlite` on the server is cut over **with the image running before this branch** (`store_cutover.py cutover <store> --confirm`, `--allow-missing` for a file that does not exist). Only `job_state` and `ai_ledger` are recorded in the docs as cut over. A paid-cache cutover removes the only file path of the paid journal, so it has to have run and been observed first (owner rule, 2026-12-15).

## Rollback (a flag is no longer a rollback)

1. Stop the server.
2. Check that no `*.pre-cutover` file exists beside a store's file (`scripts/list-cutover-leftovers.py`): `rollback` refuses to overwrite one.
3. For each retired store: `store_cutover.py rollback <store> --confirm` (exports from the database, verifies, puts the file back, sets the flag to `json`).
4. Start the previous image (the `rollback-<date>` tag): `podman-compose up -d --force-recreate --no-build` after retagging.

No schema migration is added by this stage, so the previous image opens the same database.

## Sub-tasks and acceptance checks

One commit per store: its access layers lose the file paths, its tests seed the database, and a safety test fails if normal operation reads or writes the file. Order: `job_state`, `ai_ledger`, paid caches, `applications`, `application_settings`, `filtered_ads`, `manual_jobs`, `scored_jobs`, `job_history`. Then the lock cleanup and the docs.

## Locks

| Lock | Because of JSON? |
|---|---|
| job-state process-local lock (`job-state-store.js`) | yes: removed with `job_state` |
| `ai_gate` `.ledger.lock` | partly: the ledger part goes; the lock stays for `settings.json` and the pricing overrides |
| pipeline lock (`pipeline_lock`, `isRunBusy`) | **not touched** (owner) |
| application-store lock | no: it serializes the append-only guard |
| `view_guard` `.view.lock` | no: `discovered_jobs.json` stays a file |
| config-file flocks (mutes, watchlist, board health, source settings, signal log) | no: those files are not database stores |

## Questions for the owner

None.
