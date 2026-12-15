"""The SQLite WAL-reset bug (https://sqlite.org/wal.html): affects SQLite 3.7.0 to 3.51.2 in WAL mode with two or more connections (threads or processes) writing or
checkpointing at the same instant. Fixed in 3.51.3 and in the backports 3.50.7 and 3.44.6 (a distribution's older line is not fixed: Debian bookworm has 3.40.1,
Debian stable 3.46.1). One numeric check, twin of scripts/db/sqlite-guard.js; both run the cases of tests/fixtures/sqlite-wal-reset.json.

Not a rule about this app's code: the app has several writers (the server's Node process, Python scripts and the pipeline) on one WAL database, so the library underneath must be a fixed one.
"""

from __future__ import annotations

FIRST_AFFECTED = (3, 7, 0)
LAST_AFFECTED = (3, 51, 2)
BACKPORTS = {(3, 44): 6, (3, 50): 7}  # (major, minor) -> first fixed patch of that line


def parse(version: str) -> tuple[int, ...]:
    return tuple(int(part) for part in version.split(".")[:3])


def is_affected(version: str) -> bool:
    v = parse(version)
    v = v + (0,) * (3 - len(v))
    if v < FIRST_AFFECTED or v > LAST_AFFECTED:
        return False
    fixed_from = BACKPORTS.get(v[:2])
    return not (fixed_from is not None and v[2] >= fixed_from)


def describe(version: str) -> str:
    return (f"SQLite {version} has the WAL-reset bug (3.7.0 to 3.51.2; fixed in 3.51.3, 3.50.7 and 3.44.6)" if is_affected(version)
            else f"SQLite {version} is not affected by the WAL-reset bug")
