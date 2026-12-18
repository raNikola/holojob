#!/usr/bin/env python3
"""OWNER-RUN, READ ONLY, COUNTS ONLY: why did the Active list shrink?

    env HOLOJOB_DATA_DIR=/srv/holojob/data .venv/bin/python scripts/measure_active_drop.py --then 2026-12-16T15:36:45Z
    (--snapshot data/db/snapshots/<group>-<time>.db adds the data comparison when a snapshot of that time still exists; snapshots live in data/db/snapshots/)

Works out which ads are in Active, by the rules of `composeJobList` (src/modules/jobs/allAds.js), at three points:

    A  the snapshot database, at the moment the snapshot was taken (its name carries the time)
    B  the snapshot database, now          (A -> B: only the clock moved: the Active period, deadlines)
    C  the current database, now           (B -> C: only the data moved: a run, Recalculate, a status, an application)

and prints, per point, how many ads each exclusion reason keeps out of Active, then for A -> B and B -> C how many ads left Active and why, with the
matched (at or above Settings matchMainPercent) ones counted on their own. Numbers only: no id, title, company, URL or note is printed. Both databases are
opened read only; nothing is written. Not modelled (the same in all three points, so they cannot explain a difference): the muted companies.

A self-check line prints the Active total of A and C: compare them with the 17,359 and 16,664 the screen showed. A number that differs by more than a few
means a rule this script does not model matters, and the output says so.
"""

from __future__ import annotations

import argparse
import importlib.util
import json
import os
import re
import sys
from collections import Counter
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "python"))
from storage import porting  # noqa: E402
from storage.connect import connect  # noqa: E402

_spec = importlib.util.spec_from_file_location("_measure_all_ads", ROOT / "python" / "job_discovery" / "all_ads.py")
all_ads = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(all_ads)

DAY = 86400.0
COPY_RANK = {"found": 0, "held": 1, "absent": 2, "stale": 3}
AGE_CLASSES = ("found", "held", "absent", "stale")  # allAds.js: a deadline that has not passed outweighs age for these
FILTERED = ("filtered", "filtered_incomplete")


def _time(value) -> float | None:
    if isinstance(value, (int, float)):
        return float(value) / 1000 if value > 1e11 else float(value)
    if not isinstance(value, str) or not value.strip():
        return None
    text = value.strip().replace("Z", "+00:00")
    try:
        parsed = datetime.fromisoformat(text)
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed.timestamp()


def match_key(row: dict) -> str:
    url = (row.get("jobUrl") or "").strip().lower() if isinstance(row.get("jobUrl"), str) else ""
    if url:
        return f"url:{url}"
    low = lambda k: (row.get(k) if isinstance(row.get(k), str) else "").lower()  # noqa: E731
    return f"tcl:{low('title')}|{low('company')}|{low('location')}"


def load(db_file: Path) -> dict:
    """Everything one point needs, from one database, read only."""
    conn = connect(db_file, read_only=True, run_migrations=False)
    try:
        tables = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}
        out = {"tables": tables}
        history = porting.BY_NAME["history"]
        filtered = porting.BY_NAME["filtered"]
        ledger = {k: json.loads(v) for k, v in conn.execute("SELECT key, value_json FROM history_meta ORDER BY rowid")}  # no ad text: the classes and copy groups never need it
        ledger["jobs"] = {job_id: json.loads(entry_json) for job_id, entry_json in conn.execute("SELECT job_id, entry_json FROM job_history ORDER BY rowid")}
        store = filtered.compose(conn)
        out["rows"] = all_ads.build(ledger, store if store.get("ads") else None, "ok")["rows"] if isinstance(ledger.get("jobs"), dict) else []
        out["state"] = porting.BY_NAME["job_state"].compose(conn).get("jobs", {}) if "job_state" in tables else {}
        voided_jobs, live_jobs = set(), set()
        if "applications" in tables:
            apps = porting.BY_NAME["applications"].compose(conn).get("applications", {})
            for app in apps.values():
                job_id = (app.get("posting") or {}).get("jobId")
                if not job_id:
                    continue
                voided = False
                for event in sorted(app.get("events") or [], key=lambda e: e.get("seq", 0) if isinstance(e.get("seq", 0), (int, float)) else 0):
                    if event.get("type") == "application_voided":
                        voided = True
                    elif event.get("type") == "application_restored":
                        voided = False
                (voided_jobs if voided else live_jobs).add(job_id)
        out["applied"] = live_jobs
        scored = {}
        if "jobs" in tables:
            for job_id, row_json in conn.execute("SELECT job_id, row_json FROM jobs"):
                try:
                    row = json.loads(row_json)
                except ValueError:
                    continue
                scored[job_id] = (row.get("qualification"), row.get("matchPercent"), bool(row.get("blockedBy")))
        out["scored"] = scored
        return out
    finally:
        conn.close()


def membership(data: dict, now: float, window_days: int | None, deadline_holds: bool = True) -> dict[str, str]:
    """job id -> 'active' or the reason it is not. The rules of composeJobList, in the same order. `deadline_holds=False` is the rule before 2026-12-18
    (`measure_deadline_hold.py` compares the two)."""
    rows, state, applied = data["rows"], data["state"], data["applied"]
    entries = []
    for row in rows:
        key = match_key(row)
        st = state.get(key) or {}
        status = st.get("status")
        keep = bool(st.get("keep"))
        is_applied = row["jobId"] in applied
        protected = is_applied or status == "saved" or keep
        worked = is_applied or keep or (status not in (None, "new"))
        klass = row.get("class")
        seen = _time(row.get("lastSeen"))
        recent = window_days is not None and seen is not None and now - seen <= window_days * DAY
        ends = _time(row.get("expiresAt"))
        held = deadline_holds and ends is not None and ends >= now and (not klass or klass in AGE_CLASSES)
        # historyStateOf
        hist = None
        if klass == "closed":
            hist = "expired"
        else:
            deadline = _time(row.get("expiresAt"))
            if deadline is not None and deadline < now:
                hist = "expired_deadline"
            elif window_days is not None and not protected and klass not in FILTERED and not held:
                first = _time(row.get("firstSeen")) if row.get("provider") == "stapply" else None
                if first is not None:
                    if not (now - first <= window_days * DAY):
                        hist = "archived"
                elif klass and klass not in ("found", "held") and not recent:
                    hist = "archived"
        eligible = klass in ("found", "held") or (klass == "absent" and (recent or held)) or (klass == "stale" and held)
        entries.append({"row": row, "protected": protected, "worked": worked, "hist": hist, "eligible": eligible, "applied": is_applied, "klass": klass})
    verdict: dict[str, str] = {}
    candidates = []
    for e in entries:
        job_id = e["row"]["jobId"]
        if e["hist"] == "archived":
            verdict[job_id] = f"archived: not seen within the Active period ({window_days} days), class {e['klass']}"
        elif e["hist"] and not e["protected"]:
            verdict[job_id] = "expired: confirmed closed" if e["hist"] == "expired" else "expired: the deadline passed"
        elif not (e["eligible"] or (e["worked"] and (e["protected"] or e["klass"] != "closed"))):
            verdict[job_id] = f"not in Active's classes: class {e['klass']}" + (" (seen within the period, still not eligible)" if e["klass"] not in ("absent",) else " (absent and not seen within the period)")
        else:
            candidates.append(e)
    groups: dict[str, list] = {}
    for e in candidates:
        g = e["row"].get("copyGroup")
        if g:
            groups.setdefault(g, []).append(e)
    hidden = set()
    for copies in groups.values():
        worked = [c for c in copies if c["worked"]]
        if any(c["eligible"] for c in worked):
            keep = worked
        else:
            unworked = [c for c in copies if not c["worked"]]
            if unworked:
                best = min(unworked, key=lambda c: (COPY_RANK.get(c["klass"], 9), -(_time(c["row"].get("lastSeen")) or 0), c["row"]["jobId"]))
                keep = [*worked, best]
            else:
                keep = worked
        keep_ids = {id(c) for c in keep}
        for c in copies:
            if id(c) not in keep_ids:
                hidden.add(id(c))
    for e in candidates:
        job_id = e["row"]["jobId"]
        if id(e) in hidden:
            verdict[job_id] = "a repost copy of another ad (one copy of a posting is shown)"
        elif e["applied"]:
            verdict[job_id] = "applied (an Applied ad is in History, not Active)"
        else:
            verdict[job_id] = "active"
    return verdict


def is_matched(scored: dict, job_id: str, cut: int) -> bool:
    q, pct, _ = scored.get(job_id, (None, None, False))
    return q == "matched" and isinstance(pct, int) and pct >= cut


def show(title: str, verdict: dict[str, str], scored: dict, cut: int) -> None:
    counts = Counter(verdict.values())
    matched = Counter(v for j, v in verdict.items() if is_matched(scored, j, cut))
    print(f"\n{title}: {len(verdict):,} ads known, {counts.get('active', 0):,} in Active ({matched.get('active', 0):,} matched at {cut}% or more)")
    for reason, n in sorted(counts.items(), key=lambda kv: (kv[0] != "active", -kv[1])):
        if reason != "active":
            print(f"    out: {n:>8,}  (matched: {matched.get(reason, 0):>4,})  {reason}")


def moved(title: str, before: dict[str, str], after: dict[str, str], scored: dict, cut: int) -> None:
    left = [j for j, v in before.items() if v == "active" and after.get(j, "gone: no longer known at all") != "active"]
    joined = [j for j, v in after.items() if v == "active" and before.get(j) != "active"]
    why = Counter(after.get(j, "gone: no longer known at all") for j in left)
    matched = lambda j: scored.get(j, (None, None, False))[0] == "matched" and isinstance(scored.get(j, (None, None, False))[1], int) and scored[j][1] >= cut  # noqa: E731
    print(f"\n{title}: {len(left):,} ads left Active, {len(joined):,} entered it; of those that left, {sum(1 for j in left if matched(j)):,} were matched at {cut}% or more")
    for reason, n in why.most_common():
        m = sum(1 for j in left if after.get(j, "gone: no longer known at all") == reason and matched(j))
        print(f"    left: {n:>8,}  (matched: {m:>4,})  {reason}")
    if joined:
        print(f"    entered: {len(joined):,} (by the same rules, now eligible)")


def snapshot_time(name: str) -> float | None:
    m = re.search(r"(\d{8}T\d{6})(\d*)Z", name)
    if not m:
        return None
    return datetime.strptime(m.group(1), "%Y%m%dT%H%M%S").replace(tzinfo=timezone.utc).timestamp()


def main(argv=None) -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--snapshot", type=Path, help="a database snapshot (data/db/snapshots/<group>-<time>.db); optional: without a usable one only the clock is compared")
    p.add_argument("--data-dir", type=Path, default=Path(os.environ.get("HOLOJOB_DATA_DIR") or ROOT / "data"))
    p.add_argument("--now", help="ISO time for 'now' (default: the clock)")
    p.add_argument("--then", help="ISO time of the snapshot (default: from its file name)")
    a = p.parse_args(argv)
    now = _time(a.now) if a.now else datetime.now(timezone.utc).timestamp()
    have_snapshot = a.snapshot is not None and a.snapshot.is_file()
    if a.snapshot is not None and not have_snapshot:
        print("note: that snapshot file does not exist (a later cutover removes the earlier one: only the last cutover snapshot is kept); comparing the clock only, on the current data")
    then = _time(a.then) if a.then else (snapshot_time(a.snapshot.name) if a.snapshot is not None else None)
    if then is None:
        print("refused: give the time to compare with: --then 2026-12-16T15:36:45Z (or a snapshot with the time in its name)", file=sys.stderr)
        return 2
    settings_file = a.data_dir / "ai" / "settings.json"
    settings = json.loads(settings_file.read_text(encoding="utf-8")) if settings_file.exists() else {}
    window = settings.get("activeWindowDays") if isinstance(settings.get("activeWindowDays"), int) and 1 <= settings["activeWindowDays"] <= 365 else None
    cut = settings.get("matchMainPercent") if isinstance(settings.get("matchMainPercent"), int) else 65
    print(f"Active period (Settings): {window} days; matched cut: {cut}%; snapshot taken {datetime.fromtimestamp(then, timezone.utc):%Y-%m-%d %H:%M} UTC, now {datetime.fromtimestamp(now, timezone.utc):%Y-%m-%d %H:%M} UTC ({(now - then) / 3600:.1f} h later)")
    cur = load(a.data_dir / "db" / "holojob.db")
    snap = load(a.snapshot) if have_snapshot else cur  # no snapshot: the same data at the earlier time, so only the clock differs
    for name, data in (("snapshot", snap), ("current", cur)) if have_snapshot else (("current", cur),):
        print(f"{name} database: {len(data['rows']):,} ads in the ledger and filtered store; {len(data['scored']):,} scored rows; {len(data['applied']):,} ads with a live application; {len(data['state']):,} statuses")
    va = membership(snap, then, window)
    vb = membership(snap, now, window)
    vc = membership(cur, now, window)
    scored_now = cur["scored"] or snap["scored"]
    if have_snapshot:
        show("A  snapshot data, at the snapshot's time", va, snap["scored"], cut)
        show("B  snapshot data, now", vb, snap["scored"], cut)
        show("C  current data, now", vc, scored_now, cut)
        moved("A -> B (only the clock moved)", va, vb, snap["scored"], cut)
        moved("B -> C (only the data moved)", vb, vc, scored_now, cut)
        moved("A -> C (what the screen saw)", va, vc, scored_now, cut)
    else:
        show("Then: the current data, at the earlier time", va, scored_now, cut)
        show("Now: the current data, now", vc, scored_now, cut)
        moved("Then -> now (only the clock moved: the Active period, deadlines)", va, vc, scored_now, cut)
        print("\nreading it: if the ads that left Active between then and now are about the 695 the screen lost (17,359 - 16,664) and their reasons are the Active period or a deadline, the drop is the clock. If the model's Active total at the earlier time is far from 17,359, data or a rule outside this model changed too.")
    print("\nself-check: the screen showed 17,359 before and 16,664 after; this model gives "
          f"{sum(1 for v in va.values() if v == 'active'):,} (then) and {sum(1 for v in vc.values() if v == 'active'):,} (now). Muted companies are not modelled.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
