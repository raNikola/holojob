#!/bin/sh
# Host side of measure-list-click.mjs. TEMP DATA ONLY.  sh scripts/measure-list-click.sh ROOT master|file N
# Usage from the repo: HOLOJOB_PY=.venv/bin/python sh scripts/measure-list-click.sh /tmp/x master 19500
set -e
ROOT=$1; WAY=$2; N=$3; PY=${HOLOJOB_PY:-.venv/bin/python}
case "$ROOT" in /mnt/storage/apps/holojob/data*|/mnt/storage/apps/holojob) echo "refusing the real data"; exit 2;; esac
rm -rf "$ROOT"; mkdir -p "$ROOT"
$PY scripts/measure_recalc_commit.py --seed "$ROOT/data" "$N" >/dev/null
if [ "$WAY" = master ]; then
  PYTHONPATH=python:python/job_scoring HOLOJOB_PIPELINE_LOCK="$ROOT/data/jobs/.pipeline.lock" $PY -c 'import sys; from pathlib import Path; from storage import cutover; d=Path(sys.argv[1]); cutover.cutover(d,"scored_jobs"); cutover.cutover(d,"job_state",allow_missing=True)' "$ROOT/data"
fi
podman run --rm --security-opt label=disable -v /mnt/storage/apps/holojob:/work -v "$ROOT":/m -w /work/.claude/worktrees/list-cleanup docker.io/library/node:26-bookworm node --expose-gc scripts/measure-list-click.mjs /m "$WAY" > "$ROOT/result.json" &
PID=$!
while [ ! -e "$ROOT/.write-ready" ]; do kill -0 $PID 2>/dev/null || break; sleep 0.2; done
if [ -e "$ROOT/.write-ready" ]; then
  PYTHONPATH=python:python/job_scoring $PY -c '
import sys, json
from pathlib import Path
from storage import master
d = Path(sys.argv[1]); way = sys.argv[2]
if way == "master":
    doc = master.read(d, "scored_jobs"); doc["jobs"][0]["matchScore"] = 99; master.write(d, "scored_jobs", doc)
else:
    p = d / "jobs" / "scored_jobs.json"; doc = json.loads(p.read_text()); doc["jobs"][0]["matchScore"] = 99; p.write_text(json.dumps(doc))
' "$ROOT/data" "$WAY"
  touch "$ROOT/.write-done"
fi
wait $PID
cat "$ROOT/result.json"
