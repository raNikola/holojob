# Retention

Branch `feature/retention`, from `main` (owner brief 2026-12-18, item 5).

## Sub-tasks and acceptance checks

1. Backups made on the owner's request: keep the newest N of each kind, N set in Settings. The screen lists exactly what would be removed; removal happens only after the owner confirms that list. Accept: with synthetic folders, nothing is removed by loading or by changing N; a confirm with a list that no longer matches is refused (409) and removes nothing; a confirm removes exactly the listed entries; automatic versions, snapshots and unknown names are never listed.
2. Snapshots in `data/db/snapshots` are left as they are; how the two relate is documented here and on the screen.
3. `scripts/list-data-growth.py --data-dir DIR`: sizes of what grows under the data folder, with the limit each has today. Counts, sizes and folder names only. Accept: a synthetic folder gives the expected totals; no file name from a private folder is printed; nothing is written.

## What counts as a backup made on request

| Kind | Where | Made by |
|---|---|---|
| application tracker copies | `data/backups/applications-<time>/` | legacy migration, snapshot script |
| browser state exports | `data/backups/browser-state-<time>.json` | Settings, Data migration |
| profile before an import | `data/backups/profile-import-<time>/` (already pruned to 10 at each import) | profile import |
| competency backups | `data/backups/competency-2c3-<time>/` | `competency_backup.py` |
| ledger before an older-key prune | `data/backups/older-key-<time>/` | `prune-older-key.py --apply` |
| ledger before an Infostud repair | `data/backups/infostud-description-<time>/` | `repair-infostud-descriptions.py --apply` |
| profile before a reset | `data/profile.bak-<time>/` | Settings, Reset profile |

Not backups in this sense, never listed: `data/backups/auto/` (made automatically, keeps 10, `scored_jobs` 3), `data/db/snapshots/`, the id list files, and any other name. The full-state zip is downloaded to the owner's device and not kept on the server.

## Decisions (Code; owner may revise)

| Decision | Why | Source |
|---|---|---|
| N is per kind, not across kinds | one N across kinds could remove the only copy of a kind | own |
| Default N = 5, range 1 to 100; `data/config/backup-retention.json` | nothing is removed without a confirm, so the default only decides what is offered | own |
| Newest by the time in the name | a copy keeps its name, not its modification time | own |
| The confirm sends a hash of the shown list; a changed list is refused | the owner confirms that list, not "whatever is old now" | the import preview pattern (`job-state-store.js`) |

## Backups and database snapshots

Two separate things. A backup above is a copy of a JSON document or folder, made when the owner asks for an operation; this screen prunes them. A snapshot is a whole copy of `data/db/holojob.db`, made by the code before a cutover, a schema change and a Recalculate, and keeps itself to the last 1 (cutover) and last 3 (Recalculate) (`python/storage/snapshot.py`, `KEEP`). This feature does not touch snapshots.

## Questions for the owner

None.
