"""Test seeds: documents put straight into the database of a temp data folder (a store retired in stage 7 has no file to write). The same insert the cutover uses."""

from pathlib import Path

from storage import porting, storage_config
from storage.connect import connect
from storage.tx import tx


def seed(data_dir, store: str, doc) -> None:
    """`store` is the porting name (job_state, ledger, scored, ...)."""
    conn = connect(storage_config.database_path(Path(data_dir)))
    try:
        with tx(conn, "write"):
            porting.BY_NAME[store].clear(conn)
            porting.BY_NAME[store].insert(conn, doc)
    finally:
        conn.close()
