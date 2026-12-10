"""The six ATS platforms added beside Ashby, Greenhouse and Lever (owner brief 2026-12-10, phase 2): Recruitee, Breezy, BambooHR, Pinpoint, Personio, Teamtailor.

Benchmark: ApplyPack `src/fetchers/{recruitee,breezy,bamboohr,pinpoint,personio,teamtailor}.ts` and the matching cases of `src/ats-probe.ts` (endpoints, shapes and the
vendor quirks below were read there, not rebuilt). Pure: no network, no file. `board_harvest.probe` uses `list_urls` / `postings_of`, `providers/board_provider.py` uses `normalize`.

Where a platform differs from the first three (all from the ApplyPack files above):
  * **BambooHR** answers a dead slug with a redirect to its marketing site, not a 404: the request must not follow redirects, and a 3xx is "board not found". Its list carries no
    text and no date; one request per posting (`/careers/<id>/detail`) adds them.
  * **Personio** serves XML (`<workzag-jobs>`), and a dead slug is a 307 to personio.com (so: no redirects, 3xx = not found). `?language=en` is read.
  * **Teamtailor** serves an RSS feed at `<slug>.teamtailor.com/jobs.rss`; only the vendor host is read (a custom career domain is refused: it would send a request wherever the
    owner's text points, and Holojob has no public-host guard for it).
  * **Pinpoint** serves a shared demo board (the same three postings) to registered but unconfigured tenants (ApplyPack ADR 0017): such a board is `demo`, never accepted as a company's.
"""

from __future__ import annotations

import html as _html
import re
from datetime import datetime, timezone
from urllib.parse import urlparse

NEW_PLATFORMS = ("recruitee", "breezy", "bamboohr", "pinpoint", "personio", "teamtailor")
# How each vendor answers a slug that has no board (checked live, one GET each with a made-up slug, 2026-12-10). Every one of the nine tells a dead slug apart from an empty
# board: a missing board is a 404 (BambooHR: a 302 to the vendor's site), an empty one is a 200 with an empty list. So a 200 with no postings is a VALID EMPTY board there. A
# platform missing from this table cannot tell the two apart: its empty board is stored as UNVERIFIED and shown as such, never accepted silently.
DEAD_SLUG_ANSWER = {
    "greenhouse": "404", "lever": "404", "ashby": "404", "recruitee": "404", "breezy": "404", "pinpoint": "404", "personio": "404", "teamtailor": "404", "bamboohr": "redirect",
}

# Platforms whose dead slug is a redirect: the request must not follow it, and any 3xx answer means "no such board".
NO_REDIRECT = {"bamboohr", "personio"}

LIST_URLS = {
    "recruitee": ["https://{slug}.recruitee.com/api/offers/"],
    "breezy": ["https://{slug}.breezy.hr/json?verbose=true"],
    "bamboohr": ["https://{slug}.bamboohr.com/careers/list"],
    "pinpoint": ["https://{slug}.pinpointhq.com/postings.json"],
    "personio": ["https://{slug}.jobs.personio.de/xml?language=en"],
    "teamtailor": ["https://{slug}.teamtailor.com/jobs.rss"],
}
BAMBOO_DETAIL = "https://{slug}.bamboohr.com/careers/{id}/detail"

# The three postings Pinpoint serves to an unconfigured tenant (ApplyPack ADR 0017, bolt / clerk / jooble / aiven / ciklum / kraken, measured 2026-08-31).
PINPOINT_DEMO_TITLES = frozenset({"head of dei uk", "marketing manager", "customer service rep"})
SLUG = re.compile(r"^[a-z0-9][a-z0-9-]{1,59}$")
# A subdomain that is the vendor's own page, not a company (ApplyPack `GENERIC_SUBDOMAINS`, with the vendors' own app hosts added).
GENERIC_SUBDOMAINS = {"www", "careers", "api", "app", "docs", "support", "help", "blog", "status", "jobs", "apply", "demo"}

_HOST_PATTERNS = (
    ("recruitee", re.compile(r"^([a-z0-9-]{2,60})\.recruitee\.com$")),
    ("breezy", re.compile(r"^([a-z0-9-]{2,60})\.breezy\.hr$")),
    ("bamboohr", re.compile(r"^([a-z0-9-]{2,60})\.bamboohr\.com$")),
    ("pinpoint", re.compile(r"^([a-z0-9-]{2,60})\.pinpointhq\.com$")),
    ("personio", re.compile(r"^([a-z0-9-]{2,60})\.jobs\.personio\.(?:de|com)$")),
    ("teamtailor", re.compile(r"^([a-z0-9-]{2,60})\.teamtailor\.com$")),
)


class DemoBoard(ValueError):
    """The board is a vendor's shared demo board, not a company's."""


def board_from_url(url: str) -> tuple[str, str] | None:
    """(platform, slug) for a board or posting link of one of the six platforms; None for any other URL. BambooHR needs its `/careers` path (its root is the marketing site)."""
    try:
        parsed = urlparse((url or "").strip())
    except ValueError:
        return None
    if parsed.scheme not in ("http", "https"):
        return None
    host = (parsed.hostname or "").lower()
    for platform, pattern in _HOST_PATTERNS:
        hit = pattern.match(host)
        if not hit or hit.group(1) in GENERIC_SUBDOMAINS:
            continue
        if platform == "bamboohr" and not parsed.path.lower().startswith("/careers"):
            return None
        return platform, hit.group(1)
    return None


# --- reading an answer ----------------------------------------------------------------------------------------------------------------------------

def _norm_title(title) -> str:
    return " ".join(re.sub(r"[^a-z0-9 ]+", " ", str(title or "").lower()).split())


def body_text(response) -> str:
    """The answer's text read as UTF-8 from its bytes. `requests` decodes a `text/xml` answer with no charset as ISO-8859-1 (live 2026-12-10: Personio's "–" came out as "â"),
    and every XML answer here is UTF-8. A test double with no `content` falls back to its `text`."""
    raw = getattr(response, "content", None)
    if isinstance(raw, (bytes, bytearray)):
        return bytes(raw).decode("utf-8", "replace")
    return getattr(response, "text", "") or ""


def postings_of(platform: str, response) -> list | None:
    """The postings list of one platform's answer, or None when the answer is not that platform's list (a login page, a marketing page, another shape).
    Raises `DemoBoard` for a Pinpoint board that is only the vendor's demo."""
    text = body_text(response) if platform in ("personio", "teamtailor") else ""
    if platform in ("personio", "teamtailor"):
        if platform == "personio":
            return _blocks(text, "position") if re.search(r"<workzag-jobs[\s>]", text) else None
        return _blocks(text, "item") if re.search(r"<rss[\s>]", text, re.I) else None
    try:
        data = response.json()
    except Exception:
        return None
    key = {"recruitee": "offers", "pinpoint": "data", "bamboohr": "result"}.get(platform)
    postings = (data.get(key) if isinstance(data, dict) else None) if key else (data if isinstance(data, list) else None)
    if not isinstance(postings, list):
        return None
    if platform == "pinpoint" and postings and {_norm_title(p.get("title")) for p in postings if isinstance(p, dict)} == set(PINPOINT_DEMO_TITLES):
        raise DemoBoard("Pinpoint's shared demo board")
    return postings


def company_hint(platform: str, postings: list, response) -> str:
    """The company's name when the answer itself states it ('' otherwise): Recruitee's `company_name`, Personio's `subcompany`, Breezy's `company.name`, the feed title of Teamtailor."""
    first = postings[0] if postings else None
    if platform == "recruitee" and isinstance(first, dict):
        return str(first.get("company_name") or "").strip()
    if platform == "breezy" and isinstance(first, dict) and isinstance(first.get("company"), dict):
        return str(first["company"].get("name") or "").strip()
    if platform == "personio" and isinstance(first, str):
        return _tag(first, "subcompany")
    if platform == "teamtailor":
        head = re.search(r"<channel>\s*<title>([\s\S]*?)</title>", body_text(response))
        return _html.unescape(_cdata(head.group(1))).strip() if head else ""
    return ""


def humanise(slug: str) -> str:
    """"acme-labs" -> "Acme Labs": the name a board gets when its answer names no company."""
    return " ".join(word.capitalize() for word in re.split(r"[-_.]+", slug) if word)


def _blocks(xml: str, tag: str) -> list[str]:
    return re.findall(rf"<{tag}>([\s\S]*?)</{tag}>", xml)


def _cdata(raw: str) -> str:
    hit = re.match(r"^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$", raw or "")
    return hit.group(1) if hit else (raw or "")


def _tag(block: str, tag: str) -> str:
    hit = re.search(rf"<{re.escape(tag)}(?:\s[^>]*)?>([\s\S]*?)</{re.escape(tag)}>", block)
    return _html.unescape(_cdata(hit.group(1))).strip() if hit else ""


def html_text(markup) -> str:
    """Visible text of an HTML fragment. Entities are decoded first because several boards send the markup escaped ("&lt;p&gt;")."""
    text = _html.unescape(str(markup or ""))
    text = re.sub(r"(?i)<br\s*/?>|</(?:p|div|li|h[1-6]|tr)>", "\n", text)
    text = re.sub(r"<[^>]+>", " ", text)
    text = _html.unescape(text)
    lines = [" ".join(line.split()) for line in text.splitlines()]
    return re.sub(r"\n{3,}", "\n\n", "\n".join(lines)).strip()


def _iso(value) -> str:
    text = str(value or "").strip()
    hit = re.match(r"^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}) UTC$", text)  # Recruitee's own form
    if hit:
        return f"{hit.group(1)}T{hit.group(2)}Z"
    for fmt in ("%a, %d %b %Y %H:%M:%S %z", "%a, %d %b %Y %H:%M:%S %Z"):  # an RSS date
        try:
            return datetime.strptime(text, fmt).astimezone(timezone.utc).isoformat()
        except ValueError:
            continue
    return text


def _label(prefix: str, place: str) -> str:
    if not prefix:
        return place
    if not place:
        return prefix
    return place if re.search(rf"\b{prefix}\b", place, re.I) else f"{prefix} · {place}"


def _head(*parts: tuple[str, object]) -> str:
    return " ".join(f"{name}: {str(value).strip()}." for name, value in parts if value and str(value).strip())


# --- one posting -> the fields build_canonical_job takes ------------------------------------------------------------------------------------------

def normalize(platform: str, raw, slug: str, extra: dict | None = None) -> dict | None:
    """{"id", "title", "url", "location", "description", "salary", "is_remote", "date_posted"} for one raw posting, or None when it has no id or title. `extra` carries
    what a second request added (BambooHR's detail)."""
    return _NORMALIZERS[platform](raw, slug, extra or {})


def _recruitee(o, slug, _extra):
    if not isinstance(o, dict) or (o.get("status") and o.get("status") != "published"):
        return None
    place = str(o.get("location") or "").strip()
    prefix = "Remote" if o.get("remote") else "Hybrid" if o.get("hybrid") else ""
    salary = o.get("salary") if isinstance(o.get("salary"), dict) else {}
    low, high = _num(salary.get("min")), _num(salary.get("max"))
    pay = ""
    if low or high:  # the shape job_scoring/salary.py reads: "3000 - 4000 monthly EUR"
        interval = {"month": "monthly", "year": "yearly", "hour": "hourly", "week": "weekly", "day": "daily"}.get(str(salary.get("period") or "month").lower(), "")
        amounts = [str(v) for v in dict.fromkeys(v for v in (low, high) if v)]
        pay = " ".join(x for x in (" - ".join(amounts), interval, str(salary.get("currency") or "EUR").upper()) if x)
    body = "\n\n".join(t for t in (html_text(o.get("description")), html_text(o.get("requirements"))) if t)
    return _job(o.get("id"), o.get("title"), o.get("careers_url") or (f"https://{slug}.recruitee.com/o/{o['slug']}" if o.get("slug") else ""),
                _label(prefix, place), body, pay, bool(o.get("remote")), _iso(o.get("published_at") or o.get("created_at")),
                company=o.get("company_name"))


def _num(value):
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return int(number) if number.is_integer() and number > 0 else (number if number > 0 else None)


def _breezy(p, _slug, _extra):
    if not isinstance(p, dict):
        return None
    loc = p.get("location") if isinstance(p.get("location"), dict) else {}
    country = loc.get("country") if isinstance(loc.get("country"), dict) else {}
    place = str(loc.get("name") or country.get("name") or "").strip()
    remote = bool(loc.get("is_remote"))
    kind = (p.get("type") or {}).get("name") if isinstance(p.get("type"), dict) else None
    body = "\n\n".join(t for t in (_head(("Department", p.get("department")), ("Type", kind), ("Salary", p.get("salary"))), html_text(p.get("description"))) if t)
    company = p.get("company", {}).get("name") if isinstance(p.get("company"), dict) else None
    return _job(p.get("id"), p.get("name"), p.get("url"), _label("Remote" if remote else "", place), body, str(p.get("salary") or ""), remote, _iso(p.get("published_date")), company=company)


def _pinpoint(p, _slug, _extra):
    if not isinstance(p, dict):
        return None
    loc = p.get("location") if isinstance(p.get("location"), dict) else {}
    place = str(loc.get("name") or loc.get("city") or "").strip()
    kind = str(p.get("workplace_type") or "").strip().lower()
    prefix = "Remote" if kind == "remote" else "Hybrid" if kind == "hybrid" else ""
    body = "\n\n".join(t for t in (_head(("Salary", p.get("compensation")), ("Type", p.get("employment_type_text"))),
                                       *(html_text(p.get(k)) for k in ("description", "key_responsibilities", "skills_knowledge_expertise"))) if t)
    return _job(p.get("id"), p.get("title"), p.get("url"), _label(prefix, place), body, str(p.get("compensation") or ""), prefix == "Remote", "")


def _bamboohr(row, slug, extra):
    if not isinstance(row, dict):
        return None
    detail = extra.get("detail") or {}
    place = _bamboo_place(detail.get("location"), row.get("location")) or _bamboo_place(detail.get("atsLocation"), row.get("atsLocation"))
    kind = str(detail.get("locationType") or row.get("locationType") or "")
    remote = kind == "1" or bool(row.get("isRemote"))
    prefix = "Remote" if remote else "Hybrid" if kind == "2" else ""
    pay = str(detail.get("compensation") or "").strip()
    body = "\n\n".join(t for t in (_head(("Department", row.get("departmentLabel")), ("Type", row.get("employmentStatusLabel")), ("Salary", pay)), html_text(detail.get("description"))) if t)
    return _job(row.get("id"), str(row.get("jobOpeningName") or "").strip(), f"https://{slug}.bamboohr.com/careers/{row.get('id')}", _label(prefix, place), body, pay, remote,
                _iso(detail.get("datePosted")))


def _bamboo_place(*places) -> str:
    parts: list[str] = []
    for place in places:
        if not isinstance(place, dict):
            continue
        for part in (place.get("city"), place.get("state") or place.get("province"), place.get("country") or place.get("addressCountry")):
            part = str(part or "").strip()
            if part and part.lower() not in (p.lower() for p in parts):
                parts.append(part)
        if parts:
            break
    return ", ".join(parts)


def _personio(block, slug, _extra):
    if not isinstance(block, str):
        return None
    pid, name = _tag(block, "id"), _tag(block, "name")
    offices = []
    for office in re.findall(r"<office>([\s\S]*?)</office>", block):
        office = _html.unescape(_cdata(office)).strip()
        if office and office not in offices:
            offices.append(office)
    sections = []
    for item in re.findall(r"<jobDescription>([\s\S]*?)</jobDescription>", block):
        if _tag(item, "name") == "CONTACT_PERSON":
            continue
        value = re.search(r"<value>([\s\S]*?)</value>", item)
        text = html_text(_cdata(value.group(1))) if value else ""
        title = _tag(item, "name")
        if text:
            sections.append(f"{title}\n\n{text}" if title else text)
    head = _head(("Department", _tag(block, "department")), ("Employment", ", ".join(x.replace("_", " ") for x in (_tag(block, "employmentType"), _tag(block, "schedule")) if x)),
                 ("Seniority", _tag(block, "seniority").replace("_", " ")))
    place = " / ".join(offices)
    return _job(pid, name, f"https://{slug}.jobs.personio.de/job/{pid}?language=en", place, "\n\n".join(t for t in (head, *sections) if t), "",
                bool(re.search(r"\bremote\b", place, re.I)), _iso(_tag(block, "createdAt")), company=_tag(block, "subcompany"))


def _teamtailor(block, _slug, _extra):
    if not isinstance(block, str):
        return None
    link = _tag(block, "link")
    ident = re.search(r"/jobs/(\d+)(?:[-/?#]|$)", link)
    places = []
    for loc in re.findall(r"<tt:location>([\s\S]*?)</tt:location>", block):
        label = ", ".join(x for x in (_tag(loc, "tt:city") or _tag(loc, "tt:name"), _tag(loc, "tt:country")) if x)
        if label and label not in places:
            places.append(label)
    status = _tag(block, "remoteStatus").lower()
    prefix = {"fully": "Remote", "hybrid": "Hybrid", "none": "On-site"}.get(status, "")
    body = "\n\n".join(t for t in (_head(("Department", _tag(block, "tt:department")), ("Role", _tag(block, "tt:role"))), html_text(_tag(block, "description") or _tag(block, "content:encoded"))) if t)
    return _job((ident.group(1) if ident else _tag(block, "guid") or link), _tag(block, "title"), link, _label(prefix, " / ".join(places)), body, "", status == "fully", _iso(_tag(block, "pubDate")))


def _job(ident, title, url, location, description, salary, is_remote, date_posted, *, company=None) -> dict | None:
    title = str(title or "").strip()
    if ident in (None, "") or not title:
        return None
    return {"id": str(ident), "title": title, "url": str(url or ""), "location": location or "Unspecified", "description": description, "salary": salary,
            "is_remote": bool(is_remote), "date_posted": date_posted, "company": str(company).strip() if company else ""}


_NORMALIZERS = {"recruitee": _recruitee, "breezy": _breezy, "bamboohr": _bamboohr, "pinpoint": _pinpoint, "personio": _personio, "teamtailor": _teamtailor}
