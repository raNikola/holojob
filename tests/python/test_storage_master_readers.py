"""Stage 3: nothing opens a master store's frozen JSON file by itself. A new reader of `job_history.json` or `filtered_ads.json` that parses the file directly
would, after the cutover, read a stale copy with no error: this test fails on any such line outside the files that own the access."""

import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
NAMES = re.compile(r"(job_history|filtered_ads)\.json")
ACCESS = re.compile(r"read_text|read_bytes|open\(|readFileSync|readJson|json\.loads|copyfile|copy2|copyFileSync|statSync|createReadStream|\.exists\(\)|existsSync|is_file")
# The files that own the access: they know about the database and branch on the flag, or they are the importer / exporter / verifier of the migration itself.
OWNERS = {
    "python/storage/porting.py", "python/storage/shadow.py", "python/storage/master.py", "python/storage/cutover.py", "python/storage/porting_cli.py",
    "python/job_scoring/job_history.py", "python/job_scoring/view_guard.py", "python/job_discovery/filtered_ads.py", "python/job_discovery/all_ads.py",
    "python/job_discovery/staging.py", "scripts/view-guard.js", "scripts/job-list.js", "scripts/master-store.js", "scripts/check-view-recovery.js",
    "scripts/job-history-read.js", "scripts/export-application-job-ids.js", "scripts/backup-handler.js", "scripts/application-store.js",
    "python/job_discovery/older_key_retention.py", "python/match_engine/competency_backup.py",
}
SKIP_DIRS = {"tests", "node_modules", ".venv", "graphify-out", "data"}


def _sources():
    for base in ("python", "scripts"):
        for path in (ROOT / base).rglob("*"):
            if path.suffix in (".py", ".js") and not (SKIP_DIRS & set(path.relative_to(ROOT).parts)):
                yield path


def test_no_new_reader_opens_a_master_stores_frozen_file_directly():
    offenders = []
    for path in _sources():
        rel = str(path.relative_to(ROOT))
        if rel in OWNERS or "/measure" in rel or rel.startswith("scripts/measure"):  # one-off measurement scripts are documented as reading frozen files
            continue
        for number, line in enumerate(path.read_text(encoding="utf-8", errors="replace").splitlines(), 1):
            code = line.split("#")[0] if path.suffix == ".py" else line.split("//")[0]
            if NAMES.search(code) and ACCESS.search(code):
                offenders.append(f"{rel}:{number}")
    assert not offenders, "these read a master store's JSON file directly (go through job_history.load / master.read_ledger_raw / filtered_ads.load): " + ", ".join(offenders)
