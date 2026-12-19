# Commit the 2026-12-18 storage baseline raw files (sub-task 2)

## Steps and acceptance check

1. Copy the six files (`node`, `python`, `verify` for `release2` and `stage7`) from the owner's checkout into `docs/redesign/storage-baseline-raw/`, byte for byte.
2. Check every string value and key. Accept: only counts, timings, versions, paths and checksums; no private value.

Result: accepted. Beyond counts and timings they hold SHA-256 table checksums (as `inspect-private-data.py` prints), the total ledger cost and the number of application events.

Note: `python-2026-12-18-stage7.json` records a failed `history_filter` case (`module 'all_ads' has no attribute 'read_ledger'`). The file is committed as measured.
