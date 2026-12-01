"""The inputs of the job-ops fit prompt, shared by the benchmark (scripts/measure_bench_fit.py) and production (python/job_scoring/jobops_fit.py), so a
stored benchmark reply and a production answer carry the same key for the same ad. Pure functions: nothing is read from disk here and nothing is sent.

CV text: the Experiment B `public_cv` summary plus the target-role lines P3 sends and the location line (location, relocation, work mode; owner
2026-12-01), redacted with the profile's identity, leak-checked (fail closed). Ad: public fields only (title, company, location, HTML-stripped
description cut at 16000), redacted the same way. Never a row's notes, links, source URL or scores.
"""

from __future__ import annotations

import hashlib
import json


def build_cv(profile: dict, intelligence: dict) -> dict:
    """{"text", "focus", "skills", "location", "sha256", "counts"}. Raises ValueError when an owner identifier survives the redaction."""
    from calibration import fit_b
    from redact import find_leaks, identity_of, redact_cv_text
    identity = identity_of(profile)
    sections = fit_b.summary_sections("public_cv", profile, intelligence)
    strategy = intelligence.get("roleStrategy") or {}
    roles, flat = [], []
    for label, key in (("primary", "primaryTargetRoles"), ("also open to", "secondaryTargetRoles"), ("stretch", "stretchRoles")):
        names = fit_b._lines(strategy.get(key))
        if names:
            roles.append(f"{label}: {', '.join(names)}")
            flat.extend(names)
    if roles:
        sections["Target roles"] = roles
    # The candidate location from the profile settings (owner 2026-12-01): location, relocation, work mode. One string: it fills the
    # candidate-location slots (job-ops basics.location, jobapply's header Location line) and, as its own CV section, reaches every candidate.
    basic = profile.get("basicProfile") or {}
    parts = [fit_b._plain(basic.get("location"))]
    if fit_b._plain(basic.get("relocation")):
        parts.append(f"relocation: {fit_b._plain(basic.get('relocation'))}")
    if fit_b._plain(basic.get("remotePreference")):
        parts.append(f"work mode: {fit_b._plain(basic.get('remotePreference'))}")
    location = redact_cv_text(" · ".join(p for p in parts if p), identity[0], identity[1])[0]
    if location:
        sections["Location and work preferences"] = [location]
    red = {k: [redact_cv_text(x, identity[0], identity[1])[0] for x in v] for k, v in sections.items()}
    flat = [redact_cv_text(x, identity[0], identity[1])[0] for x in flat]
    text = fit_b.render_summary(red)
    focus = {"job_titles": flat, "seniority": (red.get("Seniority") or [""])[0], "summary": (red.get("Summary") or [""])[0], "key_skills": red.get("Skills") or []}
    skills = red.get("Skills") or []
    blob = json.dumps({"text": text, "focus": focus, "skills": skills, "location": location}, ensure_ascii=False, sort_keys=True)
    leaks = find_leaks(blob, identity[0], identity[1])
    if leaks:
        raise ValueError("the CV text still holds " + ", ".join(leaks) + "; nothing is built")
    return {"text": text, "focus": focus, "skills": skills, "location": location, "sha256": hashlib.sha256(blob.encode("utf-8")).hexdigest(),
            "counts": {"chars": len(text), "sections": {k: len(v) for k, v in red.items()}, "targetRoles": len(flat), "skills": len(skills),
                       "locationSlotParts": sum(1 for p in parts if p)}}


def ad_of(row: dict, identity) -> dict:
    """Public ad fields only (title, company, location, HTML-stripped description cut at 16000), redacted like fit_b. Never notes, links, scores."""
    from calibration import fit_b
    from redact import redact_cv_text
    title, description, truncated = fit_b.ad_text(row)
    company, location = fit_b._plain(row.get("company")), fit_b._plain(row.get("location"))
    title, description, company, location = (redact_cv_text(t, identity[0], identity[1])[0] for t in (title, description, company, location))
    out = {"title": title, "company": company, "location": location, "description": description, "truncated": truncated}
    out["hash"] = hashlib.sha256(json.dumps([title, company, location, description], ensure_ascii=False).encode("utf-8")).hexdigest()[:32]
    return out
