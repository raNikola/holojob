"""Public aggregator feeds of phase 5 (owner brief 2026-12-10): Himalayas, Working Nomads, Remotive, Jobicy, 4 Day Week, solid.jobs, DOU, Djinni (its feed names no employer and no place: company "Unknown"), DevITjobs,
Landing.jobs, JobTech. Each is a free public JSON or RSS feed with **no key and no account** (ApplyPack `src/fetchers/<name>.ts` is the benchmark for the URL and the
fields; ADR 0040 for shipping them as optional sources). Pure parsers (`parse_<name>(raw) -> [fields]`) are split from the network read (`FEEDS[name].read()`), so the
tests feed them fixtures. A parser returns dicts of {id, title, company, location, url, description, date, salary, remote}; a row with no title or no id is left out.

Terms read from the ApplyPack headers (plan 0.5): solid.jobs needs a `campaign` slug on every request (400 without it) and takes the offer URL as the link-back; DOU is fine for a
self-hosted personal tool with the link-back kept; 4 Day Week only through `/api/v2` (robots disallows the rest, 60 requests/min); Jobicy asks for credit and link-back and a pause
between feeds. Holojob keeps every ad's own URL (the link-back) and reads each feed once per run, so those hold.

RemoteOK and We Work Remotely keep their own providers (`remoteok_provider.py`, `wwr_provider.py`) and since 2026-12-10 sit under the same opt-in switches and the same analytics rows.
Left out of this phase (reason): Adzuna and France Travail need a key (ApplyPack ADR 0034) and HN auto-discovery,
account-requiring sources and a local folder are out of scope by the brief.
"""

from __future__ import annotations

import html
import re
import time
import xml.etree.ElementTree as ET

import requests

USER_AGENT = "Holojob/1.0 (personal job search; contact via repository)"
TIMEOUT = 30
PLACEHOLDER = "Unknown"  # what a feed with no employer gets: company_mutes.PLACEHOLDERS never mutes it


def text_of(value) -> str:
    """HTML to plain text (entities decoded first, as ApplyPack `stripHtml`)."""
    raw = html.unescape(str(value or ""))
    raw = re.sub(r"(?i)<br\s*/?>|</p>|</li>|</div>", "\n", raw)
    raw = re.sub(r"<[^>]+>", " ", raw)
    return re.sub(r"[ \t]+", " ", re.sub(r"\n\s*\n+", "\n\n", html.unescape(raw))).strip()


def _row(id_, title, company, location, url, description, date, salary="", remote=False) -> dict | None:
    title = " ".join(str(title or "").split())
    id_ = str(id_ or url or "").strip()
    if not title or not id_:
        return None
    return {"id": id_, "title": title, "company": " ".join(str(company or "").split()) or PLACEHOLDER, "location": str(location or "").strip(),
            "url": str(url or "").strip(), "description": description or "", "date": str(date or ""), "salary": str(salary or ""), "remote": bool(remote)}


def _remote_place(raw) -> str:
    place = str(raw or "").strip()
    if not place:
        return "Remote"
    return place if re.search(r"(?i)\bremote\b", place) else f"Remote · {place}"


def _money(low, high, currency, period="") -> str:
    if not (low or high):
        return ""
    amount = f"{int(low):,}–{int(high):,}" if low and high and low != high else f"{int(low or high):,}"
    return " ".join(part for part in (amount, currency or "", f"/ {period}" if period else "") if part)


# --- JSON feeds ------------------------------------------------------------------------------------------------------------------------------------

def parse_remotive(raw) -> list[dict]:
    rows = (raw or {}).get("jobs") if isinstance(raw, dict) else None
    return [r for j in rows or [] if isinstance(j, dict) for r in [_row(
        j.get("id"), j.get("title"), j.get("company_name"), _remote_place(j.get("candidate_required_location")), j.get("url"), text_of(j.get("description")),
        j.get("publication_date"), j.get("salary") or "", True)] if r]


def parse_workingnomads(raw) -> list[dict]:
    out = []
    for j in raw if isinstance(raw, list) else []:
        if not isinstance(j, dict):
            continue
        url = j.get("url") or ""
        match = re.search(r"/job/go/(\d+)", url)
        head = " ".join(p for p in (f"Category: {j.get('category_name')}." if j.get("category_name") else "", f"Tags: {j.get('tags')}." if j.get("tags") else "") if p)
        body = text_of(j.get("description"))
        row = _row(match.group(1) if match else url, j.get("title"), j.get("company_name"), _remote_place(j.get("location")), url, f"{head}\n\n{body}".strip(), j.get("pub_date"), "", True)
        if row:
            out.append(row)
    return out


def parse_himalayas(raw) -> list[dict]:
    rows = (raw or {}).get("jobs") if isinstance(raw, dict) else None
    out = []
    for j in rows or []:
        if not isinstance(j, dict):
            continue
        place = ", ".join(j.get("locationRestrictions") or []) or "Worldwide"
        stamp = j.get("pubDate")
        date = time.strftime("%Y-%m-%d", time.gmtime(stamp)) if isinstance(stamp, (int, float)) and stamp > 0 else ""
        salary = _money(j.get("minSalary"), j.get("maxSalary"), j.get("currency"), j.get("salaryPeriod") or "")
        row = _row(j.get("guid") or j.get("applicationLink"), j.get("title"), j.get("companyName"), _remote_place(place), j.get("applicationLink"),
                   text_of(j.get("description") or j.get("excerpt")), date, salary, True)
        if row:
            out.append(row)
    return out


def parse_fourdayweek(raw) -> list[dict]:
    rows = (raw or {}).get("data") if isinstance(raw, dict) else None
    out = []
    for j in rows or []:
        if not isinstance(j, dict):
            continue
        places = [", ".join(p for p in (loc.get("city"), loc.get("country")) if p) for loc in j.get("locations") or [] if isinstance(loc, dict)]
        arrangement = str(j.get("work_arrangement") or "")
        place = "; ".join(p for p in places if p) or ("Remote" if "remote" in arrangement.lower() else "")
        salary = _money(j.get("salary_min"), j.get("salary_max"), j.get("salary_currency"), j.get("salary_period") or "")
        row = _row(j.get("id"), j.get("title"), (j.get("company") or {}).get("name"), place, j.get("url"), text_of(j.get("description")), j.get("posted_at"), salary,
                   "remote" in arrangement.lower())
        if row:
            out.append(row)
    return out


def parse_solidjobs(raw) -> list[dict]:
    rows = (raw or {}).get("jobs") if isinstance(raw, dict) else None
    out = []
    for j in rows or []:
        if not isinstance(j, dict):
            continue
        s = j.get("salary") or {}
        place = ", ".join(j.get("locations") or []) + (" · Remote" if j.get("isRemote") else "") + (" · Hybrid" if j.get("isHybrid") else "")
        row = _row(j.get("jobOfferKey"), j.get("title"), j.get("company"), place.strip(" ·"), j.get("url"), text_of(j.get("description")), j.get("validFrom") or j.get("updatedAt"),
                   _money(s.get("from"), s.get("to"), s.get("currency"), s.get("period") or ""), j.get("isRemote"))
        if row:
            out.append(row)
    return out


def parse_jobtech(raw) -> list[dict]:
    rows = (raw or {}).get("hits") if isinstance(raw, dict) else None
    out = []
    for j in rows or []:
        if not isinstance(j, dict):
            continue
        address = j.get("workplace_address") or {}
        place = ", ".join(p for p in (address.get("municipality"), address.get("region"), address.get("country")) if p)
        row = _row(j.get("id"), j.get("headline"), (j.get("employer") or {}).get("name"), place, j.get("webpage_url"), (j.get("description") or {}).get("text") or "",
                   j.get("publication_date"), j.get("salary_description") or "", False)
        if row:
            out.append(row)
    return out


# --- RSS feeds -------------------------------------------------------------------------------------------------------------------------------------

def _declare_prefixes(xml_text: str) -> str:
    """Landing.jobs writes `<lj:...>` without declaring `lj` (live 2026-12-10), which a strict parser refuses: declare every prefix a tag uses and the document does not."""
    used = set(re.findall(r"</?([A-Za-z_][\w.-]*):[A-Za-z_]", xml_text)) - {"xml", "xmlns"}
    missing = sorted(p for p in used if f"xmlns:{p}=" not in xml_text)
    if not missing:
        return xml_text
    root = re.search(r"<(?![?!])[A-Za-z_][^>\s/]*", xml_text)
    if not root:
        return xml_text
    return xml_text[: root.end()] + "".join(f' xmlns:{p}="urn:holojob:{p}"' for p in missing) + xml_text[root.end():]


def _items(xml_text: str) -> list[ET.Element]:
    try:
        root = ET.fromstring(_declare_prefixes(xml_text))
    except ET.ParseError as exc:
        raise ValueError(f"the answer is not a feed ({exc.__class__.__name__})") from exc
    return [e for e in root.iter() if e.tag.rsplit("}", 1)[-1] in ("item", "entry")]


def _child(item: ET.Element, *names: str) -> str:
    """The text of the first direct child whose local name (any namespace) is one of `names`; an Atom link's href when it has no text."""
    for el in item:
        local = el.tag.rsplit("}", 1)[-1]
        if local in names:
            return (el.text or el.attrib.get("href") or "").strip()
    return ""


def _nested(item: ET.Element, parent: str, name: str) -> str:
    for el in item:
        if el.tag.rsplit("}", 1)[-1] == parent:
            for sub in el:
                if sub.tag.rsplit("}", 1)[-1] == name:
                    return (sub.text or "").strip()
    return ""


def parse_jobicy(xml_text: str) -> list[dict]:
    out = []
    for item in _items(xml_text):
        url = _child(item, "link")
        row = _row(_child(item, "guid") or url, _child(item, "title"), _child(item, "company"), _remote_place(_child(item, "location")), url,
                   text_of(_child(item, "encoded", "description")), _child(item, "pubDate"),
                   _money(float(_child(item, "salary_min") or 0), float(_child(item, "salary_max") or 0), _child(item, "salary_currency"), _child(item, "salary_period")), True)
        if row:
            out.append(row)
    return out


def parse_landingjobs(xml_text: str) -> list[dict]:
    out = []
    for item in _items(xml_text):
        url = _child(item, "link") or next((e.attrib.get("href", "") for e in item if e.tag.rsplit("}", 1)[-1] == "link"), "")
        body = _child(item, "content", "encoded", "description", "summary")
        info = re.search(r"At (.+?) \(([^)]*)\), in ([^<\n]+?)\s*(?:<br|\n|$)", body)
        policy = _child(item, "remote_policy") or (re.search(r"Remote policy: ([^<\n]+)", body) or [None, ""])[1]
        place = ", ".join(p for p in (_nested(item, "location", "city"), _nested(item, "location", "country")) if p) or (info.group(3).strip() if info else "")
        company = _child(item, "author", "creator") or _nested(item, "author", "name") or (info.group(1).strip() if info else "")
        match = re.search(r"/at/([^?#]+)", url)
        row = _row(match.group(1).rstrip("/") if match else url, _child(item, "title"), company, f"{place} · {policy}".strip(" ·"), url.split("?")[0],
                   text_of(body), _child(item, "pubDate", "published", "updated"), _child(item, "salary"), "remote" in policy.lower())
        if row:
            out.append(row)
    return out


def parse_devitjobs(xml_text: str, host: str = "") -> list[dict]:
    out = []
    for item in _items(xml_text):
        url = _child(item, "link")
        # "Test Engineer @ Ministerie van Defensie [€46.956 - 74.928]": the role, the employer and the pay ride in the title (live 2026-12-10)
        match = re.match(r"^(.*?)\s+@\s+(.*?)(?:\s+\[([^\]]*)\])?\s*$", _child(item, "title"))
        title, company, pay = (match.group(1), match.group(2), match.group(3) or "") if match else (_child(item, "title"), _child(item, "creator", "author"), "")
        row = _row(_child(item, "guid") or url, title, company, {"germantechjobs.de": "Germany", "devitjobs.nl": "Netherlands"}.get(host, host), url,
                   text_of(_child(item, "encoded", "description")), _child(item, "pubDate"), pay)
        if row:
            out.append(row)
    return out


_AT = " в "
_REMOTE = "віддалено"
_ABROAD = "за кордоном"
_SALARY = re.compile(r"^(?:(?:від|до)\s)?[$€£]\s?\d[\d\s.,–-]*$")


def parse_dou_title(raw: str) -> dict:
    """`<Title> в <Company>[, $salary][, City…][, за кордоном][, віддалено]`: the tail is read from the end (ApplyPack `dou-title.ts`)."""
    text = " ".join(html.unescape(raw or "").split())
    at = text.find(_AT)
    out = {"title": text, "company": None, "salary": None, "places": [], "remote": False}
    if at < 0:
        return out
    out["title"] = text[:at].strip()
    segments = [s.strip() for s in text[at + len(_AT):].split(",") if s.strip()]
    while len(segments) > 1:
        last = segments[-1]
        if last == _REMOTE:
            out["remote"] = True
        elif last == _ABROAD:
            pass
        elif _SALARY.match(last):
            out["salary"] = last
        elif re.search(r"[Ѐ-ӿ]", last):  # a Cyrillic segment is a place
            out["places"].insert(0, last)
        else:
            break
        segments.pop()
    out["company"] = ", ".join(segments) or None
    return out


def parse_dou(xml_text: str) -> list[dict]:
    out = []
    for item in _items(xml_text):
        url = _child(item, "link")
        t = parse_dou_title(_child(item, "title"))
        match = re.search(r"/vacancies/(\d+)", url)
        place = ", ".join(t["places"]) + (" · віддалено" if t["remote"] else "")
        row = _row(match.group(1) if match else url, t["title"], t["company"], place.strip(" ·"), url, text_of(_child(item, "description", "encoded")), _child(item, "pubDate"),
                   t["salary"] or "", t["remote"])
        if row:
            out.append(row)
    return out


def parse_djinni(xml_text: str) -> list[dict]:
    out = []
    for item in _items(xml_text):
        url = _child(item, "link")
        title = _child(item, "title")
        company = ""
        match = re.match(r"^(.*?)\s+(?:at|в)\s+(.+)$", title)
        if match:
            title, company = match.group(1), match.group(2)
        row = _row(_child(item, "guid") or url, title, company, "", url, text_of(_child(item, "description", "encoded")), _child(item, "pubDate"))
        if row:
            out.append(row)
    return out


# --- network reads ---------------------------------------------------------------------------------------------------------------------------------

def _get(url: str, **kwargs):
    response = requests.get(url, timeout=TIMEOUT, headers={"User-Agent": USER_AGENT, **kwargs.pop("headers", {})}, **kwargs)
    response.raise_for_status()
    return response


def _xml(url: str) -> str:
    """A feed read as UTF-8 from its bytes (`requests` would read a `text/xml` answer with no charset as ISO-8859-1)."""
    return _get(url).content.decode("utf-8", "replace")


def _json_pages(url_for, parse, pages: int, more=None, pause: float = 1.0) -> list[dict]:
    rows: list[dict] = []
    for page in range(pages):
        raw = _get(url_for(page)).json()
        rows.extend(parse(raw))
        if more is None or not more(raw, page):
            break
        time.sleep(pause)
    return rows


FEEDS = {
    "remotive": lambda: parse_remotive(_get("https://remotive.com/api/remote-jobs?category=software-dev").json()),
    "workingnomads": lambda: parse_workingnomads(_get("https://www.workingnomads.com/api/exposed_jobs/").json()),
    "himalayas": lambda: _himalayas(),
    "fourdayweek": lambda: _json_pages(lambda p: f"https://4dayweek.io/api/v2/jobs?page={p + 1}", parse_fourdayweek, 3, lambda raw, p: bool((raw or {}).get("has_more"))),
    "solidjobs": lambda: _solid(),
    "jobtech": lambda: parse_jobtech(_get("https://jobsearch.api.jobtechdev.se/search?limit=100&sort=pubdate-desc").json()),
    "jobicy": lambda: parse_jobicy(_xml("https://jobicy.com/?feed=job_feed")),
    "landingjobs": lambda: parse_landingjobs(_xml("https://landing.jobs/feed")),
    # devitjobs.uk is left out: its /rss now answers a sign-up page, not a feed (live 2026-12-10). germantechjobs.de's feed is large (about 16 MB), read once per run.
    "devitjobs": lambda: [r for host in ("germantechjobs.de", "devitjobs.nl") for r in parse_devitjobs(_xml(f"https://{host}/rss"), host)],
    "dou": lambda: parse_dou(_xml("https://jobs.dou.ua/vacancies/feeds/")),
    "djinni": lambda: parse_djinni(_xml("https://djinni.co/jobs/rss/")),
}


def _himalayas() -> list[dict]:
    """The newest postings, following the API's own `nextCursor` (ApplyPack: `offset` is deprecated), five pages at most."""
    rows: list[dict] = []
    url = "https://himalayas.app/jobs/api?limit=20"
    for _ in range(5):
        raw = _get(url).json()
        rows.extend(parse_himalayas(raw))
        cursor = (raw or {}).get("nextCursor") if isinstance(raw, dict) else None
        if not cursor:
            break
        url = f"https://himalayas.app/jobs/api?limit=20&cursor={cursor}"
        time.sleep(1.0)
    return rows


def _solid() -> list[dict]:
    rows: list[dict] = []
    for page in range(3):
        raw = _get(f"https://solid.jobs/public-api/offers/IT?campaign=holojob&pageSize=500&pageIndex={page}", headers={"X-Api-Version": "1.0"}).json()
        rows.extend(parse_solidjobs(raw))
        if not ((raw or {}).get("pageIndex", page) + 1 < (raw or {}).get("totalPages", 1)):
            break
        time.sleep(0.5)
    return rows

