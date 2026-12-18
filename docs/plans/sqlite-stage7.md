# SQLite stage 7: remove the live JSON paths

Branch `feature/sqlite-stage7`. **Deployed last** (release 3). It contains release 2 (the cleanup), so it is merged after it.

## Scope

The owner confirmed (2026-12-18, read from `data/config/storage.json`) thirteen stores as master on SQLite. All thirteen have lost their JSON paths. The last three were finished after the owner approved removing tests of code that no longer exists and set the porting rules.

| Store (flag) | Stage 7 | Commit subject / note |
|---|---|---|
| `job_state`, `ai_ledger` | removed | first part |
| `application_settings`, `applications` | removed | one commit each |
| `paid_fit3`, `paid_jobops`, `paid_qualification` | removed | one commit each |
| `manual_jobs`, `scored_jobs`, `filtered_ads` | removed | one commit each |
| `job_history` | removed | a scratch ledger outside a data folder is still a plain file; one deletion commit |
| `ad_owner_data` | on by default | no flag needed; off in `DEMO_MODE` only (the demo keeps the data in the page) |
| `candidate_data` | on by default | off in `DEMO_MODE`; profile or intelligence files without the flag are refused until copied in (`candidate_cutover.py`, or `cutover-retired`) |
| `discovered_jobs`, `runs` | left | owner, 2026-12-15 (plan section 20): files stay master |
| `ai_memory` | left | not on the owner's list |

`paid_journal.py` and its overlay are not touched (owner, 2026-12-15). Its crash test exists: `tests/python/test_storage_paid_answers.py`.

The list is `RETIRED` in `python/storage/storage_config.py` and its twin in `scripts/db/storage.js`.

## Kept files

| File | Written by | Read by |
|---|---|---|
| `data/profile/candidate-profile.json`, `data/intelligence/candidate-intelligence.json` | the candidate store only (projections of `candidate_data`) | the Python discovery, scoring, tailoring and measurement scripts; the Node run routes |
| `data/jobs/discovered_jobs.json` | the view writer (file store, not retired) | the Jobs routes, scoring |
| `staging/<run>.ledger-before.json`, `*.discovered-before.json` | the run | cancel and recovery |

## What "removed" means, for a store in `RETIRED`

- The access layer has no file read and no file write. `storage.json` keeps accepting `json`: rollback writes it and the previous image reads it. `shadow` can no longer be written for these stores.
- A flag that is not `sqlite` while the JSON file exists: refused, naming `store_cutover.py cutover <store> --confirm`. Nothing is read or written.
- A flag that is not `sqlite` with no JSON file (a fresh instance): the database, created on the first write. A read creates nothing.
- `porting` (cutover, export, rollback-check, rollback, verify) keeps reading and writing the JSON files.
- A restore of a backup into an install with no database writes the JSON files; `cutover-retired` then imports them. Into an install with a database, tracker entries are restored only while the tracker is empty (as before).

## Deploy step

`store_cutover.py cutover-retired --confirm`: brings every retired store to `sqlite` whatever its state (already there: skipped; file present: cut over, after the SQLite version guard; no file: only the flag). It also copies profile files that were never copied in into the database and sets `ad_owner_data` and `candidate_data`. No schema migration is added.

## Rollback

The previous image reads the same database and the same `sqlite` flags, so **rolling back the image alone is enough**: retag the `rollback-<date>` image as the current image and `podman-compose up -d --force-recreate --no-build`.

To go further back, to the JSON files (a flag is no longer a rollback for these eleven):

1. Stop the server.
2. For each file in `RETIRED`, check that no `<file>.pre-cutover` exists beside it: `rollback` refuses to overwrite one. Move it aside if there is one.
3. `store_cutover.py rollback <store> --confirm`, once for each of `job_state`, `ai_ledger`, `application_settings`, `applications`, `paid_fit3`, `paid_jobops`, `paid_qualification`, `manual_jobs`, `scored_jobs`, `filtered_ads`, `job_history`. Each exports from the database, verifies, keeps the old file as `.pre-cutover`, puts the export in its place and sets the flag to `json`.
4. Retag the `rollback-<date>` image and start it as above.

After release 2, `candidate_data` and `ad_owner_data` have no browser copy left: they are rolled back by image only.

## Verification from the database alone

`verify_sqlite.py --database-only`: integrity check, foreign keys, and every master store exported into a private temporary folder, read back and compared.

## Locks

The job-state process-local lock and the ledger's `.ledger.lock` use are gone. The pipeline run lock, the application-store lock, `view_guard`'s `.view.lock` and the config-file flocks stay.

## Acceptance

`tests/python/test_stage7_retired.py`, over every retired store: a never-cut-over file is refused and untouched; a fresh instance reads without creating a database; no code outside `porting` opens a retired file; rollback-check, rollback and a second cutover work from the database; the deploy step ends on `sqlite` from every flag state; the database-only check passes.

## Fresh install and demo (the last three stores)

- A fresh install uses the database for all thirteen. The first write of the profile or the owner data records the flag in `storage.json`, so the profile's projection file does not later read as "never copied in".
- A browser that holds no owner data of its own follows the server without an import.
- A restore (zip or competency backup) into an install that holds no profile yet puts it into the database and records the flag. On an install with profile files that were never copied in, a zip restore still writes the files.
- The competency backup exports the ledger, the profile and the intelligence from the database and restores each store in one transaction.
