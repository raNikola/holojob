#!/usr/bin/env python3
"""Function-level proof for the scoring-pass speed-ups (owner brief 2026-12-14): the same pure functions over EVERY real ad text, once per source tree.

    verify_scoring_speedups.py --python-src DIR --data DATA_DIR [--out FILE]

Reads the snapshot (or any data dir) in place, read only; no model call, no network, nothing is written except the small hash file `--out` (mode 600).
Per function: the number of inputs, the seconds, and one sha256 over the outputs in input order. Run it with the old python/ and the new one: the hashes must be equal.
Output: counts, seconds and hashes only; no text of an ad.

Functions: redact.mask_ad_contacts, fit_p3.ad_text (-> fit_assess.ad_key), match_engine.normalize.normalize / quote_in, gates.language_demands (three times per row, as a row
scores), location_text._restrictions and the whole `_from_text`, regional_rules.text_signals, sponsorship_text.refusal_sentences, domain_transfer.ad_domains / ad_capabilities, text_utils.term_tokens.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import sys
import time
from pathlib import Path


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--python-src", required=True)
    ap.add_argument("--data", required=True)
    ap.add_argument("--out", default=None)
    ap.add_argument("--only", nargs="*", default=None, help="measure only these function names")
    args = ap.parse_args()
    src = Path(args.python_src).resolve()
    for sub in ("job_scoring", "cv_analysis", "match_engine", "."):
        sys.path.insert(0, str(src / sub))
    sys.path.append(str(src))
    os.environ.setdefault("HOLOJOB_CONFIG_DIR", str(Path(args.data) / "config"))
    import redact  # noqa: E402
    import location_text  # noqa: E402
    from calibration import fit_p3  # noqa: E402
    from match_engine import gates, normalize  # noqa: E402

    data = Path(args.data)
    rows: dict[str, dict] = {}
    for rel in ("jobs/discovered_jobs.json", "jobs/scored_jobs.json"):
        doc = json.loads((data / rel).read_text(encoding="utf-8"))
        for row in (doc.get("jobs") if isinstance(doc, dict) else doc) or []:
            if isinstance(row, dict) and (row.get("description") or "").strip():
                rows.setdefault(str(row.get("jobId")), row)
    ads = list(rows.values())
    print(f"{len(ads)} ads with a text; source {src}")
    out: dict[str, dict] = {}

    def measure(name: str, function) -> None:
        if args.only and name not in args.only:
            return
        digest, start = hashlib.sha256(), time.time()
        for row in ads:
            digest.update(repr(function(row)).encode("utf-8", "surrogatepass"))
            digest.update(b"\x00")
        seconds = time.time() - start
        out[name] = {"inputs": len(ads), "seconds": round(seconds, 2), "sha256": digest.hexdigest()}
        print(f"{name:34s} {seconds:8.2f} s  {digest.hexdigest()[:16]}")

    measure("mask_ad_contacts", lambda r: redact.mask_ad_contacts(r.get("description") or ""))
    measure("fit_p3.ad_text", fit_p3.ad_text)
    measure("normalize.normalize", lambda r: normalize.normalize(r.get("description")))
    measure("normalize.quote_in (3 quotes)", lambda r: [normalize.quote_in(q, r.get("description")) for q in ((r.get("title") or ""), "remote", (r.get("description") or "")[100:160])])

    def demands(row):
        requirements = (row.get("llmFacts") or {}).get("requirements")
        return [sorted((sorted(g), lvl) for g, lvl in gates.language_demands(row, requirements)) for _ in range(3)]

    measure("gates.language_demands (x3)", demands)
    measure("location_text._restrictions", lambda r: location_text._restrictions(r.get("description") or ""))
    import regional_rules  # noqa: E402
    import sponsorship_text  # noqa: E402

    measure("regional_rules.text_signals", lambda r: sorted(regional_rules.text_signals(r.get("description")).items()))
    measure("sponsorship_text.refusal_sentence(s)", lambda r: list(sponsorship_text.refusal_sentences(r.get("description"))))
    measure("location_text._from_text", lambda r: sorted(location_text._from_text(r.get("description") or "").items()))
    import domain_transfer  # noqa: E402
    import text_utils  # noqa: E402

    measure("domain_transfer (domains, caps)", lambda r: (sorted(domain_transfer.ad_domains(r.get("title") or "", r.get("description") or "", r.get("company") or "")),
                                                         sorted(domain_transfer.ad_capabilities(r.get("title") or "", r.get("description") or ""))))
    measure("text_utils.term_tokens", lambda r: sorted(text_utils.term_tokens(r.get("description") or "")))
    if args.out:
        fd = os.open(args.out, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump(out, fh, sort_keys=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
