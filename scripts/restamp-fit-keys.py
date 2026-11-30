"""Give the fit answers stored before 2026-11-30's fix their key (profile hash, prompt version), so they read as current. Owner-run, local, no model call.

Until the fix, fit_assess.run() stored answers without `profileSha` / `promptVersion`, so every answer read as stale and the next run would have paid
for all of them again. An answer gets today's key only when it was asked AFTER the last change of everything that key covers:
  - the profile, intelligence and profile-enrichment files (their mtimes),
  - the files of the prompt version and the profile block code (last git commit; uncommitted changes to them refuse the run).
Anything else is left as it is (stale, asked again by the next paid run). Dry run by default; --apply writes, with a backup first, under the
pipeline lock. Prints counts only.

    .venv/bin/python scripts/restamp-fit-keys.py            # dry run
    .venv/bin/python scripts/restamp-fit-keys.py --apply
"""

from __future__ import annotations

import argparse
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
for sub in ("job_scoring", "llm", "cv_analysis", "match_engine", "calibration"):
    sys.path.insert(0, str(ROOT / "python" / sub))
sys.path.append(str(ROOT / "python"))

import fit_assess  # noqa: E402
import pipeline_lock  # noqa: E402
import profile_enrichment  # noqa: E402

# What prompt_version() and fit_p3.build_profile() read, besides the data files.
KEY_CODE = ["python/calibration/fit_p3", "python/calibration/fit_p3.py", "python/match_engine/fit3.py", "python/match_engine/fit3_roles.json",
            "python/match_engine/competencies.py", "src/data/competencies", "src/data/domainAdjacency.json", "python/job_scoring/domain_transfer.py",
            "python/cv_analysis/redact.py", "python/job_scoring/profile_enrichment.py"]


def git(*args: str) -> str:
    return subprocess.run(["git", "-C", str(ROOT), *args], check=True, capture_output=True, text=True).stdout.strip()


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--apply", action="store_true", help="write the keys (without it: counts only)")
    args = ap.parse_args(argv)
    if git("status", "--porcelain", "--", *KEY_CODE):
        print("refused: the prompt or profile-block code has uncommitted changes; nothing written")
        return 1
    code_at = datetime.fromisoformat(git("log", "-1", "--format=%cI", "--", *KEY_CODE))
    data = [fit_assess.PROFILE_PATH, ROOT / "data" / "intelligence" / "candidate-intelligence.json", profile_enrichment.ENRICHMENT_PATH]
    missing = [p.name for p in data[:2] if not p.exists()]
    if missing:
        print(f"refused: {', '.join(missing)} missing; nothing written")
        return 1
    data_at = max(datetime.fromtimestamp(p.stat().st_mtime, timezone.utc) for p in data if p.exists())
    changed_at = max(code_at, data_at)
    ctx = fit_assess.load_context(data[0], data[1])
    lock = pipeline_lock.acquire()
    if lock is None:
        print(pipeline_lock.BUSY_MESSAGE)
        return pipeline_lock.EXIT_LOCKED
    try:
        path = fit_assess.store_path()
        entries = fit_assess.read_store(path)
        before = sum(1 for e in entries.values() if fit_assess.is_current(e, ctx.block["sha256"], ctx.version))
        updated, counts = fit_assess.restamp_legacy(entries, ctx.block["sha256"], ctx.version, changed_at)
        print(f"store {len(entries)} entries; current now {before}; key inputs last changed {changed_at.isoformat(timespec='seconds')}; {counts}")
        if not args.apply:
            print("dry run: nothing written (--apply writes, with a backup first)")
            return 0
        fit_assess.merge_into_store(path, updated)
        after = sum(1 for e in fit_assess.read_store(path).values() if fit_assess.is_current(e, ctx.block["sha256"], ctx.version))
        print(f"written: current now {after}. Run Re-score so the list shows them as current.")
        return 0
    finally:
        lock.release()


if __name__ == "__main__":
    raise SystemExit(main())
