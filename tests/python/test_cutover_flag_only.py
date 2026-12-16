"""`store_cutover.py flag <store> sqlite`: only a store with no JSON master file (ad_owner_data) may be switched by the bare flag, and only once its table exists.
Every other store still becomes master only through `cutover` (import, verify, flip)."""

import importlib.util
import json
from pathlib import Path

from storage import storage_config as sc
from storage.connect import connect

ROOT = Path(__file__).resolve().parents[2]


def _cli():
    spec = importlib.util.spec_from_file_location("_store_cutover_flag", ROOT / "scripts" / "store_cutover.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_owner_data_flag_needs_the_table_and_other_stores_still_refuse(tmp_path, capsys):
    cli = _cli()
    assert cli.main(["flag", "ad_owner_data", "sqlite", "--confirm", "--data-dir", str(tmp_path)]) == 2  # no database yet
    assert sc.backend(tmp_path, "ad_owner_data") == "json"
    connect(sc.database_path(tmp_path)).close()  # a new database is migrated, table included
    assert cli.main(["flag", "job_state", "sqlite", "--confirm", "--data-dir", str(tmp_path)]) == 2
    assert sc.backend(tmp_path, "job_state") == "json"
    assert cli.main(["flag", "ad_owner_data", "sqlite", "--confirm", "--data-dir", str(tmp_path)]) == 0
    assert sc.backend(tmp_path, "ad_owner_data") == "sqlite"
