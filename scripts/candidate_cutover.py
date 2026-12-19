"""Owner-run switch of the profile and the intelligence to the server (TD-02). Counts and hashes only; nothing is printed from the documents.

    env HOLOJOB_DATA_DIR=/mnt/storage/apps/holojob/data .venv/bin/python scripts/candidate_cutover.py             # what it would do (writes nothing)
    env HOLOJOB_DATA_DIR=/mnt/storage/apps/holojob/data .venv/bin/python scripts/candidate_cutover.py --confirm   # copy the two files into the database, verify, set the flag
    ... candidate_cutover.py --rollback --confirm                                                      # flag back to json (the projection files hold the last documents)

The copy is byte for byte: the existing profile and intelligence (the server's copies as of now) become rows; nothing is regenerated and no paid call is made.
The files stay where they are as a derived projection. A browser's own, newer copy comes in afterwards through Settings > Profile on the server (the verified import).
Stop the server first (a request in flight is not protected) and let any run finish: the pipeline lock is taken.
"""

import argparse
import json
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "python"))
sys.path.insert(0, str(ROOT / "python" / "job_scoring"))
from job_scoring import pipeline_lock  # noqa: E402
from storage import candidate_repo, cutover, storage_config  # noqa: E402


def main(argv=None) -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--data-dir", type=Path, default=Path(os.environ.get("HOLOJOB_DATA_DIR") or ROOT / "data"))
    p.add_argument("--confirm", action="store_true")
    p.add_argument("--rollback", action="store_true")
    p.add_argument("--if-needed", action="store_true", help="exit 0 without doing anything when the server already holds them (for a deploy block)")
    a = p.parse_args(argv)
    print(f"data dir: {a.data_dir.resolve()}", file=sys.stderr)
    flag = storage_config.backend(a.data_dir, "candidate_data")
    if not a.confirm:
        files = {d: candidate_repo.projection_path(a.data_dir, d).exists() for d in candidate_repo.DOMAINS}
        print(json.dumps({"would": "rollback to json" if a.rollback else "copy the profile and intelligence files into the database and set the flag", "flag_now": flag, "files": files, "needs": "--confirm, server stopped, no run in progress"}))
        return 0
    if flag == "sqlite" and a.if_needed and not a.rollback:  # already done: the server's documents are the master and the files are not copied over them again
        print(json.dumps({"flag": flag, "already_done": True}))
        return 0
    lock = pipeline_lock.acquire(path=cutover.lock_file(a.data_dir))
    if lock is None:
        print(f"refused: {pipeline_lock.BUSY_MESSAGE}", file=sys.stderr)
        return 1
    try:
        if a.rollback:
            storage_config.set_backend(a.data_dir, "candidate_data", "json")
            print(json.dumps({"flag": "json"}))
            return 0
        try:
            report = candidate_repo.seed(a.data_dir)
        except (storage_config.StorageNotReady, ValueError) as err:
            print(f"refused: {err}", file=sys.stderr)
            return 1
        if not report["verified"]:
            print("refused: the read-back did not match; the flag was not set", file=sys.stderr)
            print(json.dumps(report, indent=2))
            return 1
        storage_config.set_backend(a.data_dir, "candidate_data", "sqlite")
        report["flag"] = "sqlite"
        print(json.dumps(report, indent=2))
        return 0
    finally:
        lock.release()


if __name__ == "__main__":
    sys.exit(main())
