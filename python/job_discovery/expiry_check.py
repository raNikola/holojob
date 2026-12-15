"""The automatic expiry check (owner brief 2026-12-11).

Ads that come from a search source (Workable, Stapply and similar) are never closed by absence: a board snapshot proves a closure, a search does not, so an
expired ad stays Active. This step looks at the page of such an ad, with free public HTTP reads only (no model, no login, no bot-check bypass), and closes the ad
ONLY on a positive "gone" signal that was verified for that source. Never on an error, a timeout, a 403, a 429, a redirect to something unclear or a missing text:
those leave the ad open and are counted as unclear or errors. On a 429 (or a bot check) the source is not asked again in the run.

Who is looked at: the open ads inside the Recommended window (`recommended_window.py`), and the Saved and Keep ads, whose source cannot prove a closure itself
(`job_history.CLOSURE_PROVIDERS` are skipped: the ledger snapshot closes those). LinkedIn (JobSpy) and Glassdoor are not looked at: no method within their terms exists.
Closing is the ledger's own mechanism (`closedAt`), with the reason "expired at source" beside it; nothing else about the ad changes.

Verified signals (read-only probes of 2026-12-11, `docs/DECISIONS.md`): jobs.workable.com answers 410 for an ad that is gone (the Bnberry "Senior Technical Product
Manager" ad and two more ads of the ledger), and 200 with the posting for a live one. A source with no verified signal has no rule here and is never closed.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[2]
for sub in ("job_discovery", "job_scoring", "job_import", "llm"):
    if str(ROOT / "python" / sub) not in sys.path:
        sys.path.insert(0, str(ROOT / "python" / sub))

import job_history  # noqa: E402
import recommended_window  # noqa: E402
import safe_fetch  # noqa: E402
import source_settings  # noqa: E402

REASON = "expired at source"
GONE, LIVE, UNCLEAR, ERROR, RATE_LIMITED = "gone", "live", "unclear", "error", "rate_limited"
# What a candidate that was not conclusively checked is called in the run record (and on Activity for a Saved or Keep ad).
SKIP_CAP, SKIP_RATE, SKIP_UNSUPPORTED, SKIP_RECENT = "expiry_cap", "expiry_rate", "expiry_unsupported", "expiry_recent"
LEFT_UNCLEAR, LEFT_ERROR = "expiry_unclear", "expiry_error"
TIMEOUT_CODES = ("timeout", "unreachable")



def _scored_store():
    """`job_scoring/scored_store.py` (the scored list from the database when that store is master)."""
    folder = str(Path(__file__).resolve().parents[1] / "job_scoring")
    if folder not in sys.path:
        sys.path.append(folder)
    import scored_store  # noqa: PLC0415
    return scored_store

def _same_page(a: str, b: str) -> bool:
    x, y = urlsplit(a), urlsplit(b)
    return (x.hostname or "").lower() == (y.hostname or "").lower() and x.path.rstrip("/") == y.path.rstrip("/")


def outcome_of(url: str, fetch) -> tuple:
    """("page", final_url, html) or ("refused", code, status). Anything unexpected is an error: it never closes an ad."""
    try:
        page = fetch(url)
        return ("page", page.url, page.html)
    except safe_fetch.FetchRefused as exc:
        return ("refused", exc.code, exc.status, exc.url)  # the 4th item is where the error came from (None when not an HTTP answer)
    except Exception:  # noqa: BLE001 - a fetcher that fails in any way is an error, never a gone
        return ("refused", "error", None)


def _common(result: tuple) -> str | None:
    """The part of the verdict every source shares: a limit or a failure is never a closure."""
    if result[0] == "refused":
        code, status = result[1], result[2]
        if status == 429 or code == "bot_check":
            return RATE_LIMITED
        if code in TIMEOUT_CODES or code == "error":
            return ERROR
    return None


def workable_rule(url: str, result: tuple) -> str:
    """jobs.workable.com: HTTP 410 is the board's own "gone" answer (verified 2026-12-11). 200 on the same page is live. Everything else is unclear or an error."""
    shared = _common(result)
    if shared:
        return shared
    if result[0] == "refused":
        return GONE if (result[1] == "http_error" and result[2] == 410) else UNCLEAR  # 403, 404, 5xx, login wall, not html: nothing proved
    return LIVE if _same_page(url, result[1]) else UNCLEAR  # redirected elsewhere (a company page, a search): unclear, never gone


LEVER_POSTING = re.compile(r"^/[^/]+/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/?$", re.I)


def lever_rule(url: str, result: tuple) -> str:
    """An ad of the Stapply dataset on jobs.lever.co (read 2026-12-14, `docs/DECISIONS.md`): Lever answers 404 on the page of a posting it no longer has (and its postings
    API says "Document not found"), 200 on the same address for a live one, both in the same week. Gone only for a 404 that comes from the ad's own address, which is
    a posting address (company, uuid): a 404 after a redirect, on another address, or on an address of another shape proves nothing. 403, 5xx, a login wall: unclear."""
    shared = _common(result)
    if shared:
        return shared
    if result[0] == "refused":
        code, status, where = result[1], result[2], (result[3] if len(result) > 3 else None)
        if code == "http_error" and status == 404 and where and _same_page(url, where) and LEVER_POSTING.match(urlsplit(url).path):
            return GONE
        return UNCLEAR
    return LIVE if _same_page(url, result[1]) and result[2].strip() else UNCLEAR


BUILTIN_POSTING = re.compile(r"^/job/[^/]+/\d+/?$")
BUILTIN_REMOVED = re.compile(r"Sorry, this job was removed at\s+\d{1,2}:\d{2}")


def builtin_rule(url: str, result: tuple) -> str:
    """An ad of the Stapply dataset on builtin.com (read 2026-12-14): a removed ad still answers 200 on its own address, with the banner "Sorry, this job was removed at
    10:08 p.m. (UTC) on <day>"; a live ad has none. Gone only when that banner (with its time) is in the page of the ad's own address. A page without it is live; an
    empty page, another address, any HTTP error: unclear. If the site changes the wording the ad stays open (never the other way)."""
    shared = _common(result)
    if shared:
        return shared
    if result[0] == "refused" or not _same_page(url, result[1]) or not BUILTIN_POSTING.match(urlsplit(url).path) or not result[2].strip():
        return UNCLEAR
    return GONE if BUILTIN_REMOVED.search(result[2]) else LIVE


# (provider, host) -> rule. A source appears here only after its "gone" signal was read on a real gone ad and a live one. A Stapply ad is asked host by host: the dataset
# gathers 95 sources, and a 429 from one host says nothing about another, so each host is its own source here.
RULES = {
    ("workable", "jobs.workable.com"): workable_rule,
    ("stapply", "jobs.lever.co"): lever_rule,
    ("stapply", "builtin.com"): builtin_rule,
}
SOURCE_NAMES = {("workable", "jobs.workable.com"): "workable", ("stapply", "jobs.lever.co"): "stapply-lever", ("stapply", "builtin.com"): "stapply-builtin"}


def rule_for(provider, url: str):
    return RULES.get((str(provider or "").lower(), (urlsplit(url or "").hostname or "").lower()))


def _parse(value):
    try:
        moment = datetime.fromisoformat(str(value))
        return moment if moment.tzinfo else moment.replace(tzinfo=timezone.utc)
    except (TypeError, ValueError):
        return None


def candidate_ids(active: list[dict], rows: dict[str, dict], *, target: int | None, line: int | None, cuts: tuple[int, int]) -> tuple[list[str], list[str]]:
    """(the protected ads first, then the window's ads in the walk's order) as ids: the Saved and Keep ads (not Applied, not hand-entered, not closed) and the
    open ads of the Recommended window. The window is worked out over the Active ads that are not protected, as the list does."""
    protected = [str(a["id"]) for a in active if a.get("ownerProtected") and not a.get("applied") and not a.get("manualEntry") and not a.get("closed")]
    mine = {str(a["id"]) for a in active if not a.get("ownerProtected") and not a.get("closed")}
    pool = [rows[i] for i in mine if i in rows]
    matching = any(isinstance(r.get("matchPercent"), int) for r in rows.values())
    window = recommended_window.recommended_window_ids(pool, matching=matching, target=target, line=line, cuts=cuts)
    return protected, window


def run(entries: dict, protected: list[str], window: list[str], settings: dict, *, fetch=safe_fetch.fetch_page, sleep=time.sleep,
        now: datetime | None = None, titles: dict[str, dict] | None = None) -> dict:
    """Check the candidates and change `entries` (the ledger's jobs) in place: `expiryCheckedAt` on every ad that was asked, and `closedAt` with `closedReason` on an
    ad proved gone. Returns the run record's `expiry` block: per-source counts and what was left."""
    moment = now or datetime.now(timezone.utc)
    stamp = moment.isoformat(timespec="seconds")
    wait_days = timedelta(days=settings["recheckDays"])
    summary = {"enabled": True, "candidates": 0, "checked": 0, "closed": 0, "unclear": 0, "errors": 0, "bySource": {}, "skipped": {}, "protectedLeft": [], "expected": {},
               "closedIds": []}
    stopped: set[str] = set()
    cap = settings["maxPerRun"]
    asked = 0

    def count(source: str, key: str) -> None:
        one = summary["bySource"].setdefault(source, {"checked": 0, "closed": 0, "unclear": 0, "errors": 0, "stopped": False})
        one[key] += 1

    def left(job_id: str, reason: str) -> None:
        is_protected = job_id in protected_set
        summary["skipped"][reason] = summary["skipped"].get(reason, 0) + 1
        if not is_protected:
            return
        if reason in (SKIP_UNSUPPORTED, SKIP_RECENT):  # a state of the source or of the interval, not something that went wrong: one count line on Activity
            summary["expected"][reason] = summary["expected"].get(reason, 0) + 1
        else:
            info = (titles or {}).get(job_id, {})
            summary["protectedLeft"].append({"jobId": job_id, "title": str(info.get("title") or ""), "company": str(info.get("company") or ""), "reason": reason})

    protected_set = set(protected)
    seen: set[str] = set()
    for job_id in [*protected, *window]:
        if job_id in seen:
            continue
        seen.add(job_id)
        entry = entries.get(job_id)
        job = (entry or {}).get("job") or {}
        url = str(job.get("jobUrl") or "")
        provider = (entry or {}).get("provider")
        if not entry or entry.get("closedAt") or provider in job_history.CLOSURE_PROVIDERS:
            continue  # not in the ledger (hand-entered), already closed, or a source whose snapshot closes it itself
        rule = rule_for(provider, url)
        if rule is None:
            left(job_id, SKIP_UNSUPPORTED)
            continue
        summary["candidates"] += 1
        source = SOURCE_NAMES[((str(provider)).lower(), (urlsplit(url).hostname or "").lower())]
        checked_at = _parse(entry.get("expiryCheckedAt"))
        if checked_at and moment - checked_at < wait_days:
            left(job_id, SKIP_RECENT)
            continue
        if source in stopped:
            left(job_id, SKIP_RATE)
            continue
        if asked >= cap:
            left(job_id, SKIP_CAP)
            continue
        if asked:
            sleep(settings["delaySeconds"])
        asked += 1
        verdict = rule(url, outcome_of(url, fetch))
        count(source, "checked")
        summary["checked"] += 1
        if verdict == RATE_LIMITED:
            stopped.add(source)
            summary["bySource"][source]["stopped"] = True
            count(source, "errors")
            summary["errors"] += 1
            left(job_id, SKIP_RATE)
            continue
        entry["expiryCheckedAt"] = stamp
        if verdict == GONE:
            entry["closedAt"] = stamp
            entry["closedReason"] = REASON
            summary["closed"] += 1
            summary["closedIds"].append(job_id)
            count(source, "closed")
        elif verdict == LIVE:
            pass
        elif verdict == ERROR:
            summary["errors"] += 1
            count(source, "errors")
            left(job_id, LEFT_ERROR)
        else:
            summary["unclear"] += 1
            count(source, "unclear")
            left(job_id, LEFT_UNCLEAR)
    return summary


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="Check the open ads of search sources for an expiry signal (free HTTP reads; closes only on a verified gone signal)")
    ap.add_argument("--root", type=Path, default=ROOT)
    ap.add_argument("--active-json", type=Path, required=True, help="the Active list's rows (list-active-groups.js --detail)")
    args = ap.parse_args(argv)
    import ai_gate  # noqa: PLC0415 - Settings: the walk's target, line and thresholds are the window's

    data = args.root / "data" / "jobs"
    try:
        settings = source_settings.expiry_check(source_settings.read())
    except source_settings.SourcesError:  # an unreadable settings file: the defaults stand, nothing is guessed on
        settings = source_settings.expiry_check(None)
    if not settings["enabled"] or settings["maxPerRun"] == 0:
        print(json.dumps({"step": "expiry", "enabled": False}))
        return 0
    ledger_file = data / job_history.LEDGER_FILE
    ledger = job_history.load(ledger_file)
    active = json.loads(args.active_json.read_text(encoding="utf-8"))
    scored = data / "scored_jobs.json"
    store = _scored_store()
    rows = {str(r.get("jobId")): r for r in (store.read(scored).get("jobs") or [])} if store.exists(scored) else {}
    gate = ai_gate.load_settings()
    cuts = tuple(ai_gate.match_thresholds())
    protected, window = candidate_ids(active, rows, target=ai_gate.match_target(gate), line=ai_gate.min_fit_score(gate), cuts=cuts)
    titles = {i: {"title": rows[i].get("title"), "company": rows[i].get("company")} for i in protected if i in rows}
    summary = run(ledger["jobs"], protected, window, settings, titles=titles)
    if summary["checked"]:  # something was asked: the ledger and its view are written once
        import view_guard  # noqa: PLC0415

        ledger["generation"] = (ledger.get("generation") or 0) + 1
        ledger["updatedAt"] = job_history.now_iso()
        view_guard.commit(ledger, data / "discovered_jobs.json", ledger_file)
    print(f"expiry check: {summary['checked']} pages read, {summary['closed']} closed, {summary['unclear']} unclear, {summary['errors']} errors")
    print(json.dumps({"step": "expiry", **summary}))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
