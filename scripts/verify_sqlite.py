"""Stage 1 of docs/redesign/SQLITE_MIGRATION_PLAN.md (section 7). See python/storage/porting.py. Counts, ids and hashes only."""

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "python"))

from storage.porting_cli import verify_main  # noqa: E402

if __name__ == "__main__":
    sys.exit(verify_main())
