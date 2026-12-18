#!/usr/bin/env python3
"""What the scoring pass feeds, hashed once per source tree (owner brief 2026-12-14): the walk order, the Recommended window, the effective settings and the reading prompt-cost estimate.

    verify_scoring_downstream.py --python-src DIR --data DATA_DIR

Read only on DATA_DIR (a snapshot); no model call, no network (sockets closed), nothing written. Prints counts and sha256 only. Run it with the old python/ and the new one: equal hashes.
The inputs are the scored rows and Settings stored in DATA_DIR; the estimate is `enrich_jobs --dry-run` on a scratch copy of the discovered file (it sends nothing and writes nothing).
"""

from __future__ import annotations

import argparse
import contextlib
import hashlib
import io
import json
import os
import socket
import sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent))
from store_read import read_store  # noqa: E402


def sha(value) -> str:
    return hashlib.sha256(json.dumps(value, sort_keys=True, ensure_ascii=False, default=str).encode("utf-8")).hexdigest()


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--python-src", required=True)
    ap.add_argument("--data", required=True)
    args = ap.parse_args()
    socket.socket.connect = socket.socket.connect_ex = lambda *a, **k: (_ for _ in ()).throw(OSError("no network"))
    src, data = Path(args.python_src).resolve(), Path(args.data).resolve()
    for sub in ("job_scoring", "llm", "cv_analysis", "job_discovery", "."):
        sys.path.insert(0, str(src / sub))
    sys.path.append(str(src))
    os.environ["HOLOJOB_AI_DIR"] = str(data / "ai")
    os.environ["HOLOJOB_CONFIG_DIR"] = str(data / "config")
    import ai_gate  # noqa: E402
    import jobops_fit  # noqa: E402
    import recommended_window  # noqa: E402

    settings = ai_gate.load_settings()
    print(f"effective settings   {sha(settings)[:16]}  ({len(settings)} keys)")
    rows = read_store(data / "jobs" / "scored_jobs.json")["jobs"]
    line = int(settings.get("minFitScore") or 70)
    walk = jobops_fit.reading_rank_ids(rows, line)
    print(f"walk order           {sha(walk)[:16]}  ({len(walk)} ads)")
    target = settings.get("matchTarget")
    cuts = (int(settings.get("matchHighPercent") or 90), int(settings.get("matchMainPercent") or 65))
    for matching in (True, False):
        window = recommended_window.recommended_window_ids(rows, matching=matching, target=target, line=line, cuts=cuts)
        print(f"recommended window   {sha(window)[:16]}  ({len(window)} ads, matching={matching})")
    print(f"scored rows          {sha([r.get('jobId') for r in rows])[:16]}  ({len(rows)} rows, order)")
    # the reading prompt-cost estimate: the dry run of the reading step over the discovered ads of the snapshot
    import enrich_jobs  # noqa: E402

    out = io.StringIO()
    sys.argv = ["enrich_jobs.py", "--dry-run", "--jobs", str(data / "jobs" / "discovered_jobs.json"), "--intelligence", str(data / "intelligence" / "candidate-intelligence.json")]
    with contextlib.redirect_stdout(out):
        code = enrich_jobs.main()
    lines = [line for line in out.getvalue().splitlines() if "prompt size" in line or "to read now" in line or "kept as they are" in line]
    print(f"reading estimate     {sha(lines)[:16]}  (exit {code}): " + " | ".join(l.strip() for l in lines))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
