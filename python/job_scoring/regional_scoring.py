"""The scoring side of the regional rules (regional_rules.py): the scorer's own remote and work-mode readers, the blocker the outcome becomes, and
the gate that keeps an excluded ad away from the paid steps. Nothing here calls a model or changes a score.

An excluded ad (a US on-site or hybrid role, a US remote role limited to US residents) is shown as Blocked with the rule's reason, so it leaves
Recommended and the paid steps skip it (they skip Blocked rows already); it stays in the ledger. An explicit refusal of sponsorship outside the
profile's work rights is Blocked too. Unconfirmed and warn are flags beside the score and block nothing (as `eligibility` Unconfirmed always was).
"""

from __future__ import annotations

import eligibility
import regional_rules as rr
from dimensions.location_match import is_remote_job, job_work_mode

_rules_cache: dict = {}


def rules() -> dict:
    """The rules of this process (defaults plus data/config/regional-rules.json), read once."""
    if "rules" not in _rules_cache:
        _rules_cache["rules"] = rr.load_rules()[0]
    return _rules_cache["rules"]


def assess(job: dict, prefs: dict, rules_: dict | None = None) -> dict:
    """The text-stage outcome of one ad with the scorer's own remote / work-mode readers.

    The B2B exception of eligibility.py holds here too: an ad that refuses sponsorship but accepts B2B / contractor work is not Blocked for a
    candidate who says B2B is available; it stays Unconfirmed."""
    result = rr.classify(job, prefs, rules_ or rules(), text=True, remote_fn=is_remote_job, mode_fn=job_work_mode)
    if result["outcome"] == rr.BLOCKED and (prefs.get("workAuthorization") or {}).get("b2bAvailable") and eligibility.b2b_wording(job.get("description")):
        return {**result, "outcome": rr.UNCONFIRMED, "code": "b2b_exception", "reason": f"{result['reason']}; the ad also accepts B2B or contractor work"}
    return result


def row_fields(result: dict) -> dict | None:
    """What the scored row carries about the rule: codes and a short reason, never ad text. None when the rule says keep."""
    if result["outcome"] == rr.KEEP:
        return None
    keys = ("outcome", "code", "region", "country", "mode", "modeBasis", "reason")
    return {k: result.get(k) for k in keys}


def blocker(result: dict) -> dict | None:
    """The blocking fact of an exclusion or an explicit refusal, in the shape `blocking.blockers` returns, else None."""
    if result["outcome"] == rr.EXCLUDE:
        text = f"excluded by the regional rules: {result['reason']}"
        if result.get("modeBasis") == "inferred":
            # No field of the ad says on-site: the mode is the rules' assumption, and the owner can tell it from an exclusion read from the ad.
            text += " (inferred from the US city location, no remote mark)" if result.get("region") == "us" else " (inferred from the city location, no remote mark)"
        return {"kind": "region_excluded", "text": text}
    if result["outcome"] == rr.BLOCKED:
        return {"kind": "region_sponsorship_refused", "text": result["reason"]}
    return None


def excluded_before_paid_step(job: dict, prefs: dict, rules_: dict | None = None) -> bool:
    """True when the regional rules exclude the ad: no reading, no classification, no other paid call is worth making for it."""
    return assess(job, prefs, rules_)["outcome"] == rr.EXCLUDE
