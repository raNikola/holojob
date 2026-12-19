# Measurement harness and the TD-18 5x crash (owner brief 2026-12-19)

## Sub-tasks and acceptance checks

1. A failed child keeps its whole stderr, bounded (first 4,000 and last 12,000 characters) and without values of the data (quoted values, addresses, e-mails, long lines and `JSON.parse` sources are left out). Accept: `tests/js/measureStderr.test.js`.
2. `history_filter` in `measure_storage_baseline.py` reads the database (`all_ads.stored`), not the removed `read_ledger`. Criteria unchanged. Accept: `tests/python/test_storage_measure.py`.
3. Reproduce the 5x crash on synthetic data.

## Result of the diagnosis: the real-data crash is not reproduced

Synthetic data (`~/holojob-eval/td18`: 25,350 scored rows, database 572 MB; the real database is 728 MB), Node 26 container, child mode as the harness runs it.

| Run | Outcome |
|---|---|
| 1x | passes, peak RSS 719 MB, first request 5.9 s |
| 5x | passes, peak RSS 2,332 MB, first request 29.8 s, slowest warm request 617 ms |
| 7x (3.99 GB, more data than real 5x) | fails: `FATAL ERROR: Ineffective mark-compacts near heap limit`, at about 2,046 MB of heap, while reading rows from SQLite |
| Code from before TD-18, 5x | passes, peak RSS 4,763 MB |
| Code from before TD-18, 7x | fails with the same heap error |

- **What is established:** the child gets Node's default heap (about 2 GB here), not the parent's `--max-old-space-size=12000`, and the list route can exhaust it at large sizes. The live server has the default heap too.
- **What is not established:** that this is what happened on the real data. A heap failure ends in native stack frames; the owner's run kept `Node.js v26.15.1`, which is how an uncaught JavaScript error ends.
- The code from before TD-18 runs out of heap at the same synthetic size, so the limit is not new, and nothing in the TD-18 code was found to be defective. It is unchanged. This does not rule out a fault that only the real data triggers.
- The server sets no heap option (`docker-compose.yml`, `Dockerfile`), so the child's default is the server's condition.

## What the real-data run needs

The same command as before (after this branch is merged); the result now holds the error itself (`database.scales.5x.stderr`). Fish:

    podman run --rm --security-opt label=disable -v /mnt/storage/apps/holojob:/work:ro -v /mnt/storage/apps/holojob/data:/work/data:ro -w /work docker.io/library/node:26-bookworm node --expose-gc --max-old-space-size=12000 scripts/measure-storage-baseline.js > /mnt/storage/apps/holojob/logs/node-after-harness.json 2> /mnt/storage/apps/holojob/logs/node-after-harness.err

## Decisions (Code; owner may revise)

| Decision | Why | Source |
|---|---|---|
| The child's heap limit stays the default; it is now recorded (`heap_limit_mb`) | A larger one would measure conditions the server does not have, and make runs incomparable | own |
| The kept stderr is redacted, not verbatim | Error messages can quote ad text, and result files are read outside the server | owner rule on private values |
