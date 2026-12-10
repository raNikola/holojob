"""What each discovery source is, without importing the scrapers behind it.

provider_registry.py maps these names to their provider classes (and pulls in
JobSpy, pandas and Playwright); this module stays light, so the Settings API can
list the sources and their switches in a fast child process.

`opt_in` sources are in no provider group and never run because nothing turned
them off: they run only while the owner has switched them on, with recorded
consent, in Settings > Sources (source_settings.py). Every other source still
follows the groups below until board switching (SOURCES_SPEC.md, Phase 3b).
"""

from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class SourceDefinition:
    name: str
    opt_in: bool = False


SOURCE_DEFINITIONS = {
    d.name: d
    for d in (
        SourceDefinition("jobspy"),
        SourceDefinition("greenhouse"),
        SourceDefinition("lever"),
        SourceDefinition("ashby"),
        SourceDefinition("wellfound"),
        SourceDefinition("remoteok", opt_in=True),  # owner brief 2026-12-10: an optional aggregator like the feeds below, off until switched on (no consent text is about a licence, only a confirm)
        SourceDefinition("yc"),
        SourceDefinition("wwr", opt_in=True),
        SourceDefinition("infostud"),
        SourceDefinition("workable"),
        SourceDefinition("stapply"),  # CC0 dataset, queried in place; on by default, its own switch in Settings > Sources
        # Boards of watched companies on six more ATS platforms (providers/board_provider.py); they read nothing until a watched company is on them.
        SourceDefinition("recruitee"),
        SourceDefinition("breezy"),
        SourceDefinition("bamboohr"),
        SourceDefinition("pinpoint"),
        SourceDefinition("personio"),
        SourceDefinition("teamtailor"),
        # Undocumented API, terms restrict use (sections 7 and 8): only with the owner's consent.
        SourceDefinition("joberty", opt_in=True),
        # Public aggregator feeds (providers/feed_provider.py, owner brief 2026-12-10): no key, no account, shipped OFF; the owner switches one on after reading Source analytics.
        SourceDefinition("himalayas", opt_in=True),
        SourceDefinition("workingnomads", opt_in=True),
        SourceDefinition("remotive", opt_in=True),
        SourceDefinition("jobicy", opt_in=True),
        SourceDefinition("fourdayweek", opt_in=True),
        SourceDefinition("solidjobs", opt_in=True),
        SourceDefinition("dou", opt_in=True),
        SourceDefinition("djinni", opt_in=True),
        SourceDefinition("devitjobs", opt_in=True),
        SourceDefinition("landingjobs", opt_in=True),
        SourceDefinition("jobtech", opt_in=True),
    )
}

MORE_ATS = ["recruitee", "breezy", "bamboohr", "pinpoint", "personio", "teamtailor"]

PROVIDER_GROUPS = {
    "all": [
        "jobspy", "infostud", "greenhouse", "lever", "ashby", "wellfound",
        "yc", "stapply", *MORE_ATS,
    ],
    "ats": ["greenhouse", "lever", "ashby", *MORE_ATS],
    "remote": ["workable", "jobspy", "stapply"],
    "startup": ["yc", "wellfound", "ashby"],
    "serbia": ["jobspy", "infostud", "workable", "greenhouse", "lever", "ashby", "stapply", *MORE_ATS],
}

STANDARD_GROUP = "serbia"


def opt_in_names() -> list[str]:
    return [name for name, d in SOURCE_DEFINITIONS.items() if d.opt_in]
