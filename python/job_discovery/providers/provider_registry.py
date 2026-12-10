"""Provider registry and group resolution."""

from __future__ import annotations

from providers.ashby_provider import AshbyProvider
from providers.board_provider import BamboohrProvider, BreezyProvider, PersonioProvider, PinpointProvider, RecruiteeProvider, TeamtailorProvider
from providers.greenhouse_provider import GreenhouseProvider
from providers.jobspy_provider import JobSpyProvider
from providers.lever_provider import LeverProvider
from providers.remoteok_provider import RemoteOKProvider
from providers.wellfound_provider import WellfoundProvider
from providers.wwr_provider import WWRProvider
from providers.yc_provider import YCProvider
from providers.infostud_provider import InfostudProvider
from providers.joberty_provider import JobertyProvider
from providers.feed_provider import FEED_PROVIDERS
from providers.workable_provider import WorkableProvider
from providers.stapply_provider import StapplyProvider
from source_definitions import PROVIDER_GROUPS  # noqa: F401  (re-exported)

PROVIDER_CLASSES = {
    "jobspy": JobSpyProvider,
    "greenhouse": GreenhouseProvider,
    "lever": LeverProvider,
    "ashby": AshbyProvider,
    "wellfound": WellfoundProvider,
    "remoteok": RemoteOKProvider,
    "yc": YCProvider,
    "wwr": WWRProvider,
    "infostud": InfostudProvider,
    "workable": WorkableProvider,
    "stapply": StapplyProvider,
    # Boards of watched companies on six more ATS platforms (board_provider.py): skipped while no watched company is on one.
    "recruitee": RecruiteeProvider,
    "breezy": BreezyProvider,
    "bamboohr": BamboohrProvider,
    "pinpoint": PinpointProvider,
    "personio": PersonioProvider,
    "teamtailor": TeamtailorProvider,
    "joberty": JobertyProvider,  # opt-in (source_definitions.py): in no group
    # remoteok and wwr are opt-in too since 2026-12-10 (source_definitions.py): off until the owner switches them on
    **FEED_PROVIDERS,  # the public aggregator feeds: opt-in, off until the owner switches one on
}


def resolve_providers(spec: str) -> list[str]:
    key = (spec or "serbia").strip().lower()
    if key in PROVIDER_GROUPS:
        return list(PROVIDER_GROUPS[key])

    names = []
    for part in key.split(","):
        name = part.strip().lower()
        # A list may mix groups and names ("serbia,joberty").
        for member in PROVIDER_GROUPS.get(name) or [name]:
            if member in PROVIDER_CLASSES and member not in names:
                names.append(member)
    return names


def get_provider(name: str):
    cls = PROVIDER_CLASSES.get(name.lower())
    if cls is None:
        raise ValueError(f"Unknown provider: {name}")
    return cls()
