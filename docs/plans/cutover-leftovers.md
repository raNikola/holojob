# Cutover leftovers

Branch `feature/cutover-leftovers`, from `main` (owner brief 2026-12-18, item 4).

## Sub-tasks and acceptance checks

1. `scripts/list-cutover-leftovers.py --data-dir DIR`: per category, the count, total size and the relative name of each leftover, with a one-line note on what it is for. Read only. Accept: on a synthetic data folder every category is listed with the right sizes; nothing is opened or changed.
2. `--delete <category> --confirm`: removes that category only and prints what it removed; without `--confirm` it refuses, exit 2, and removes nothing. Accept: the other categories and every other file survive.
3. `store_cutover.py rollback-check` removes its own `*.rollback-check` output after a successful verify and says so; on a failed verify the files stay. Accept: tests for both.

## Decisions (Code; owner may revise)

| Decision | Why | Source |
|---|---|---|
| Categories: `import-database` (`holojob.db.new` and its `-wal`/`-shm`), `from-db`, `pre-cutover`, `rollback-check` | the four names of the brief | owner |
| Only the direct children of `db`, `jobs`, `cache`, `applications`, `ai`, `analytics` are matched; `db/snapshots` and anything deeper are never touched; symlinks are never followed or listed | the exports are written beside their sources; a delete command must not reach further than that | own |
| A leftover that is a folder (`analytics/runs.from-db`) is one item, sized as the sum of its files | it was written as one export | porting.py |
| `rollback` itself still keeps its export until it has moved it into place; only `rollback-check` cleans up | brief | owner |

## Note on `*.pre-cutover`

The frozen file a cutover leaves keeps its original name. `*.pre-cutover` is made by `rollback`, which moves that frozen file aside before putting the export in its place. `rollback` refuses to run while one exists. The note the script prints says so; keep the category until stage 7 is deployed (owner).

## Questions for the owner

None.
