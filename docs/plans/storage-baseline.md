# Storage baseline, repeated (TD-01)

Branch `feature/storage-baseline-s7`, from `main` (owner brief 2026-12-18, item 7). Plan section 10 of `docs/redesign/SQLITE_MIGRATION_PLAN.md`.

## Sub-tasks and acceptance checks

1. The two baseline scripts gain the new keys: database size, WAL size, writer wait under a concurrent read, the 5x point. Accept: the whole chain runs on a synthetic data folder with a database master, in the node image with the data mounted read only.
2. `scripts/compare_storage_baseline.py` prints per metric the value, the criterion and PASS or FAIL against the owner's criteria. Accept: tests for a pass, a failure and a missing number.

## Criteria (owner; fixed, not to be changed or extended)

Warm Jobs request at 1x at most 300 ms; slowest warm request at 5x under 1 s; single-row update at most 50 ms; Node peak RSS at most 1 GB; data integrity with no errors and no differences. The slower first request right after a scoring write is accepted: reported, not counted.

## Decisions (Code; owner may revise)

| Decision | Why | Source |
|---|---|---|
| Route measurements run on a private temporary copy of the data inside the container, removed at the end; the data is mounted read only | the list route opens the database for writing and cannot run on read-only data | own |
| 5x is a real database with the job rows five times over (and a file that is still master grown the same way), behind the real route | the old in-memory growth no longer passes through the storage being measured | own |
| "Warm Jobs request" means every query of the baseline, each judged by its median | picking one query would be a choice after the fact | own |
| Single-row update is the slower of a status write and a scored-row write | both are single-row updates the app makes | own |
| Node peak RSS is read in a fresh process that runs only the list route | the old script also loads the whole scored file into the same process | own |
| Integrity is `verify_sqlite.py --database-only` (added here and on the stage 7 branch, same code) | comparing with the JSON files fails by design after a cutover | own |
| A missing number is a FAIL | a criterion that was not measured has not passed | own |

The before run used Node 20.20.2; both after runs use Node 26. The comparison states every difference in versions and data size and adjusts nothing.

## Running it (owner; twice: after the dependency update is deployed, and after stage 7)

Raw results go to `docs/redesign/storage-baseline-raw/`. Run with no job run in progress. Name the second run `-stage7` in place of `-deps`.

```fish
podman run --rm --security-opt label=disable -v /srv/holojob:/work:ro -v /srv/holojob/data:/work/data:ro -w /work docker.io/library/node:26-bookworm node --expose-gc --max-old-space-size=12000 scripts/measure-storage-baseline.js > /srv/holojob/docs/redesign/storage-baseline-raw/node-after-deps.json
and env HOLOJOB_DATA_DIR=/srv/holojob/data /srv/holojob/.venv/bin/python /srv/holojob/scripts/measure_storage_baseline.py --root /srv/holojob > /srv/holojob/docs/redesign/storage-baseline-raw/python-after-deps.json
and env HOLOJOB_DATA_DIR=/srv/holojob/data /srv/holojob/.venv/bin/python /srv/holojob/scripts/verify_sqlite.py --data-dir /srv/holojob/data --database-only --json > /srv/holojob/docs/redesign/storage-baseline-raw/verify-after-deps.json
env HOLOJOB_DATA_DIR=/srv/holojob/data /srv/holojob/.venv/bin/python /srv/holojob/scripts/compare_storage_baseline.py --after-node /srv/holojob/docs/redesign/storage-baseline-raw/node-after-deps.json --after-python /srv/holojob/docs/redesign/storage-baseline-raw/python-after-deps.json --verify /srv/holojob/docs/redesign/storage-baseline-raw/verify-after-deps.json
```

## Questions for the owner

None.
