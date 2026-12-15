"""The Recommended window, stated over stamped rows (owner decision 2026-12-11).

Recommended is the first N ads (N = Settings matchTarget) in the order the Matching walk goes down (`jobops_fit.reading_rank_ids`), counting only the ads the
walk counts (`enrich_jobs._Matching.counts`): open, not Blocked, not Applied / Saved / Keep / Rejected (Dismissed, owner decision 2026-12-14), with a job-ops score at or above Settings minFitScore, and matched
at the lower match threshold or more (while no ad is matched at all: read). The browser's list says the same in `src/modules/jobs/recommendedWindow.js`; the
shared fixture `tests/fixtures/recommended-window.json` runs through both, so the list's window and the walk's count cannot drift apart.
No model call, nothing is written.
"""

from __future__ import annotations

DEFAULT_CUTS = (90, 65)  # high, main (Settings matchHighPercent / matchMainPercent; never a number the owner did not set in production: callers pass them)


def _blocked(row: dict) -> bool:
    return bool(row.get("blockedBy")) or row.get("applyRecommendation") == "Blocked" or row.get("qualification") == "blocked"


def match_band(row: dict, cuts: tuple[int, int] = DEFAULT_CUTS) -> str | None:
    """The row's band the way `matchBandOf` (qualification.js) says it: high | main | low | unclear | blocked, or None when not matched yet."""
    if _blocked(row):
        return "blocked"
    percent = row.get("matchPercent")
    if row.get("qualification") == "unclear":
        return None if row.get("readStatus") == "not_read" or row.get("dataStatus") == "not_read" or row.get("matchLabel") == "Not read" else "unclear"
    if row.get("qualification") != "matched" or not isinstance(percent, int) or isinstance(percent, bool):
        return None
    high, main = cuts
    return "high" if percent >= high else "main" if percent >= main else "low"


def window_exclusion(row: dict) -> str | None:
    """The state that keeps an ad out of the window AND out of every new paid step of the walk (owner decision 2026-12-14, one definition): Rejected, closed,
    expired, or left out by the ranking layer. The reason code or None; `windowExclusionOf` in src/modules/jobs/recommendedWindow.js says the same. Saved, Keep and
    Applied are not decided here (they take no place and the walk reads them in its own first pass)."""
    if row.get("status") == "rejected":
        return "rejected"
    if (row.get("class") == "closed") if row.get("class") else row.get("isClosed") is True:  # `isClosedAd` (jobHistory.js)
        return "closed"
    if row.get("historyState") == "expired":
        return "expired"
    if row.get("rankExcluded"):
        return "rank_excluded"
    return None


def counts_in_window(row: dict, *, matching: bool, line: int | None, cuts: tuple[int, int] = DEFAULT_CUTS) -> bool:
    if window_exclusion(row) or row.get("protectedAd") or _blocked(row):
        return False
    score = row.get("jobopsScore")
    if not isinstance(score, int) or isinstance(score, bool) or (line is not None and score < line):
        return False
    if matching:
        return match_band(row, cuts) in ("high", "main")
    return row.get("aiEnrichment") != "missing"


def foreign_ad(row: dict) -> bool:
    """`foreignAd` in recommendedWindow.js: the ad's detected language is clearly outside the profile's (stamped at scoring, ad_text_facts.py) and it is not Saved or Keep."""
    return row.get("adLanguageForeign") is True and not row.get("protectedAd")


def recommended_window_ids(rows: list[dict], *, matching: bool, target: int | None, line: int | None, cuts: tuple[int, int] = DEFAULT_CUTS,
                           hide_foreign: bool = False) -> list[str]:
    """The ids of the window in the walk's order: job-ops score high to low, then newest first seen, then the ad id. `target` None or under 1: every counted ad.
    `hide_foreign` (Settings hideForeignLanguageAds, owner brief 2026-12-15): foreign-language ads are removed BEFORE the window is formed, so it may hold fewer than
    `target`. A viewing option only: the walk's own count (`counts_in_window`) is unchanged, so it reads and pays for the same ads as before."""
    ranked = [r for r in rows if counts_in_window(r, matching=matching, line=line, cuts=cuts) and not (hide_foreign and foreign_ad(r))]
    ranked.sort(key=lambda r: str(r.get("jobId")))
    ranked.sort(key=lambda r: str(r.get("firstSeen") or ""), reverse=True)
    ranked.sort(key=lambda r: -r["jobopsScore"])
    limit = target if isinstance(target, int) and target >= 1 else len(ranked)
    return [str(r.get("jobId")) for r in ranked[:limit]]
