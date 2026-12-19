# Delete the migration leftovers (sub-task 1, run 2026-12-19)

Owner approval for this one step on the real `data/`. No branch of its own; this record sits on `chore/storage-baseline-raw`.

## Preconditions and result

| Check | Result |
|---|---|
| No run in progress (newest run records, pipeline lock, processes) | newest record finished 2026-12-18; no lock holder; no pipeline process; the one schedule fires at 03:30 |
| Master stores are `sqlite` in `storage.json` | all 14 (the brief said 13); `discovered_jobs` and `runs` are `shadow` by design |
| `verify_sqlite.py --database-only` | ok: integrity ok, 0 foreign key violations; exports and compares the 11 stores of `cutover.STORES` |
| Release 3 merged | `release/3-stage7` is an ancestor of `main` |

## Deleted (with `list-cutover-leftovers.py --delete CATEGORY --confirm`)

| Category | Items | Bytes |
|---|---|---|
| `from-db` | 8 | 510,887,534 |
| `rollback-check` | 9 | 572,561,137 |
| `import-database` | 3 | 514,912,256 |
| Total | 20 | 1,598,360,927 |

Re-list: 0 items in every category. `jobs/scored_jobs.json.pre-deploy-20261201` kept. The running container was not touched and answers 200 on `/`.
