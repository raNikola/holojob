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

Run after releases 1 and 2 are deployed (the running image is then release 2's), with `main` checked out in `/srv/holojob`:

```fish
podman image exists localhost/holojob:rollback-release3; or podman tag localhost/holojob:latest localhost/holojob:rollback-release3; and git -C /srv/holojob merge --ff-only release/3-stage7; and env HOLOJOB_COMMIT=(git -C /srv/holojob rev-parse HEAD) podman-compose -f /srv/holojob/docker-compose.yml build; and podman-compose -f /srv/holojob/docker-compose.yml stop; and env HOLOJOB_DATA_DIR=/srv/holojob/data /srv/holojob/.venv/bin/python /srv/holojob/scripts/migrate_sqlite.py; and env HOLOJOB_DATA_DIR=/srv/holojob/data /srv/holojob/.venv/bin/python /srv/holojob/scripts/store_cutover.py cutover-retired --confirm; and env HOLOJOB_DATA_DIR=/srv/holojob/data /srv/holojob/.venv/bin/python /srv/holojob/scripts/verify_sqlite.py --database-only; and podman-compose -f /srv/holojob/docker-compose.yml up -d --force-recreate --no-build
```

The tag `rollback-release3` is written once: running the block again after a failed step does not overwrite it with the new image.

`cutover-retired` brings every store to `sqlite` whatever its state. With all thirteen already `sqlite` it writes nothing (no file, flag or row) and prints `data dir: ...` and a JSON object naming each store `already master`, with `wall_seconds` and `peak_rss_mb`; exit 0, and the same on every later run. A store that is not `sqlite`: its file is imported (rows, a snapshot, the flag), or with no file only the flag is set; profile files never copied in are copied. `migrate_sqlite.py` has no new schema version (it prints `schema is current`; only its `db_writers` bookkeeping row moves).

**Merge:** release 3 contains release 2, so `--ff-only` works after release 2 was fast-forwarded into `main`. If `main` has a commit release 3 lacks (a merge commit, a hotfix), the block stops before anything changes; run `git -C /srv/holojob merge --no-edit release/3-stage7` and then the block again.

## Rollback

**Image only (enough):** release 2 reads the same database with the same `sqlite` flags.

```fish
podman tag localhost/holojob:rollback-release3 localhost/holojob:latest; and podman-compose -f /srv/holojob/docker-compose.yml up -d --force-recreate --no-build
```

**Back to the JSON files too:** export every file store from the database, set its flag to `json`, then start the release 2 image.

```fish
podman-compose -f /srv/holojob/docker-compose.yml stop; and for s in job_state ai_ledger application_settings applications paid_fit3 paid_jobops paid_qualification manual_jobs scored_jobs filtered_ads job_history; env HOLOJOB_DATA_DIR=/srv/holojob/data /srv/holojob/.venv/bin/python /srv/holojob/scripts/store_cutover.py rollback $s --confirm; end; podman tag localhost/holojob:rollback-release3 localhost/holojob:latest; and podman-compose -f /srv/holojob/docker-compose.yml up -d --force-recreate --no-build
```

- `rollback` exports, verifies, keeps the old file as `<file>.pre-cutover`, puts the export in its place and sets the flag to `json` last. A file is never read while stale.
- A store it refuses (`refused: ...`, for example a `.pre-cutover` file already there, or nothing to export) stays `sqlite`; release 2 reads it from the database. The loop goes on, so the app still starts. The `;` after `end` is deliberate for that reason.
- `ad_owner_data`, `candidate_data` and `ai_memory` stay `sqlite`: release 2 reads them from the database, and there is no browser copy to go back to.
- The `.pre-cutover` files block a second rollback until they are moved away.
- `main` still holds release 3 afterwards: a later `build` brings it back.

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
