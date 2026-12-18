"""Stage 4a: nothing opens the scored list or the hand-entered jobs file by itself. Once either store is master in the database its JSON file is frozen, and a program that
parses it directly would read a stale copy with no error. Every production file that names `scored_jobs.json` or `manual_jobs.json` must go through the access layer
(`scored_store.py` in Python, `master-store.js` in Node) or be a tool listed here as reading the frozen files by name."""

import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
NAMES = re.compile(r"(scored_jobs|manual_jobs)\.json")
APPROVED = re.compile(r"scored_store|readJobsFile|jobsFileExists|readScoredDocument|readManualDocument|master\.read|master\.write|_scored_store|masterJobsDir|jobs_dir\(|readSlimScored")
# Not the application: evaluation, calibration and one-off analysis tools, and the migration's own importer/exporter/verifier. They read the frozen files by name and say so in their docs.
TOOLS = re.compile(r"(^python/calibration/|^scripts/(measure|experiment_|simulate_|replay_|analyze_|audit_|check_ceiling|verify_scoring|list_|import_qualification|coverage_check|role-tier|ats_pilot|pilot_ats|harvest_ats|count-owner|measure)|^python/storage/)")
# Reviewed by hand (2026-12-15): each names the file without opening it, or passes the path on to a routed function.
PATH_ONLY = {"scripts/db/storage.js": "the table of retired store files", 
    "python/job_scoring/classify_new.py": "passes the path to run_budget.prior_view (routed)",
    "python/job_scoring/enrich_jobs.py": "passes the path to run_budget.prior_view (routed)",
    "python/job_scoring/rescore_kept.py": "passes the path to import_job_url.merge_into_scored (routed)",
    "python/job_scoring/kept_ads.py": "a docstring only",
    "python/job_discovery/older_key_retention.py": "a docstring only",
    "python/job_scoring/auto_backup.py": "backs up the file before a file re-score; a master re-score is written by scored_store and its backup is the database snapshot",
    "scripts/auto-backup.js": "the same, Node twin",
    "scripts/api/paths.js": "the path constant; every reader of it goes through master-store.js",
}
SKIP_DIRS = {"tests", "node_modules", ".venv", "graphify-out", "data"}


def _code(path: Path) -> str:
    lines = []
    for line in path.read_text(encoding="utf-8", errors="replace").splitlines():
        stripped = line.strip()
        if stripped.startswith(("#", "//", "*", "/*", '"""')):
            continue
        lines.append(line)
    return "\n".join(lines)


def test_every_production_file_that_names_the_two_files_goes_through_the_access_layer():
    offenders = []
    for base in ("python", "scripts"):
        for path in (ROOT / base).rglob("*"):
            rel = str(path.relative_to(ROOT))
            if path.suffix not in (".py", ".js", ".mjs") or SKIP_DIRS & set(path.relative_to(ROOT).parts) or TOOLS.search(rel) or rel in PATH_ONLY:
                continue
            code = _code(path)
            # a name inside a string or docstring that only describes (a message, a help text) is not an access: a file needs the layer only if it also touches files
            if NAMES.search(code) and not APPROVED.search(code) and re.search(r"read_text|read_bytes|open\(|readFileSync|writeFileSync|existsSync|json\.loads|write_private_text|write_text|statSync|scoredPath|SCORED_PATH|MANUAL_PATH|JOBS_PATH", code):
                offenders.append(rel)
    assert not offenders, "these name scored_jobs.json / manual_jobs.json and touch files without the access layer: " + ", ".join(sorted(offenders))


ACCESS_LINE = re.compile(r"read_text|read_bytes|open\(|readFileSync|writeFileSync|existsSync|json\.loads|write_private_text|write_text|copyFile|statSync")
# Files that own the file access to the two stores. Everywhere else, a line that names one of the two files AND opens something is a stale-read hole.
LINE_OWNERS = {"scripts/db/storage.js", "scripts/master-store.js", "scripts/job-list.js", "scripts/db/scored-slim.js", "scripts/backup-handler.js", "python/job_scoring/scored_store.py", "python/storage/master.py"}


def test_no_line_outside_the_access_layer_opens_the_two_files_by_name():
    offenders = []
    for base in ("python", "scripts"):
        for path in (ROOT / base).rglob("*"):
            rel = str(path.relative_to(ROOT))
            if path.suffix not in (".py", ".js", ".mjs") or SKIP_DIRS & set(path.relative_to(ROOT).parts) or TOOLS.search(rel) or rel in PATH_ONLY or rel in LINE_OWNERS:
                continue
            for number, line in enumerate(_code(path).splitlines(), 1):
                line = line.split("#")[0] if path.suffix == ".py" else line.split(" //")[0]  # the name in a trailing comment is not an access
                if NAMES.search(line) and ACCESS_LINE.search(line) and not APPROVED.search(line):
                    offenders.append(f"{rel}:{number}")
    assert not offenders, "a line names scored_jobs.json / manual_jobs.json and opens it directly: " + ", ".join(offenders)
