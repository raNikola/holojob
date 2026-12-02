"""The regional rules (python/job_scoring/regional_rules.py) as discovery uses them: decide from the board's own fields, before any description is fetched.

An ad the structured stage excludes (a US role the board marks on-site or hybrid, a city-level US location with no remote mark) costs no description
request. It is still returned and saved: it stays in the ledger with no text, and scoring shows it as Blocked with the rule's reason
(regional_scoring.py). Only structure is read here, never an ad sentence, and no model is called.

The profile comes from the candidate intelligence the run already loaded (`jobFitPreferences`: work rights and relocation); without work rights the rules
are dormant. Loaded by path: discovery must not put job_scoring on sys.path (its modules would shadow this package's).
"""

from __future__ import annotations

import importlib.util
import logging
from pathlib import Path

logger = logging.getLogger(__name__)

_FILE = Path(__file__).resolve().parents[1] / "job_scoring" / "regional_rules.py"
_spec = importlib.util.spec_from_file_location("_discovery_regional_rules", _FILE)
rules_module = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(rules_module)

_state: dict = {"prefs": {}, "rules": None, "problems": []}


def configure(intelligence: dict | None, rules: dict | None = None) -> list[str]:
    """Set the profile preferences of this run. Returns the config problems (an unreadable owner file falls back to the defaults)."""
    loaded, problems = (rules, []) if rules is not None else rules_module.load_rules()
    _state.update(prefs=dict((intelligence or {}).get("jobFitPreferences") or {}), rules=loaded, problems=problems)
    return problems


def exclusion_before_fetch(job: dict) -> dict | None:
    """The rule's result (`code`, `modeBasis`: stated | inferred) when the board's own fields exclude the ad, else None. None too when the rules are not configured."""
    if _state["rules"] is None:
        return None
    result = rules_module.classify(job, _state["prefs"], _state["rules"], text=False)
    return result if result["outcome"] == rules_module.EXCLUDE else None


def excluded_before_fetch(job: dict) -> str | None:
    """The rule code (`us_onsite`, ...) when the board's own fields exclude the ad, else None. None too when the rules are not configured."""
    result = exclusion_before_fetch(job)
    return result["code"] if result else None


def is_inferred(result: dict | None) -> bool:
    """True when the exclusion rests on an assumption: the mode was inferred from a city location, no ad field says on-site."""
    return bool(result) and result.get("modeBasis") == "inferred"
