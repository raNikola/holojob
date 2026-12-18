"""Test seeds: documents put straight into the database of a temp data folder (a store retired in stage 7 has no file to write). The same insert the cutover uses."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "python"))  # also run as a script by the JS fixtures (tests/js/db/cutOver.js)

from storage import cutover, master, porting, storage_config  # noqa: E402
from storage.connect import connect  # noqa: E402
from storage.tx import tx  # noqa: E402


def seed(data_dir, store: str, doc) -> None:
    """`store` is the porting name (job_state, ledger, scored, ...)."""
    conn = connect(storage_config.database_path(Path(data_dir)))
    try:
        with tx(conn, "write"):
            porting.BY_NAME[store].clear(conn)
            porting.BY_NAME[store].insert(conn, doc)
    finally:
        conn.close()


def cut_over(data_dir, *only: str) -> None:
    """What the owner's cutover leaves behind, for fixtures that write a retired store's JSON file: every such file present is imported (by the real
    `porting` code) and its flag set to `sqlite`. Call it after writing the fixtures; name the stores to import only those (a stale file of another
    store would otherwise roll that store back)."""
    data_dir = Path(data_dir)
    for name in only or storage_config.RETIRED:
        store = cutover.STORES[name]
        if not store.source_path(data_dir).exists():
            continue
        doc, problems = store.read(data_dir)
        assert not problems, problems
        conn = connect(storage_config.database_path(data_dir))
        try:
            with tx(conn, "write"):
                store.clear(conn)
                store.insert(conn, doc)
                if name in master.FLAG_STORE:
                    master._bump(conn, name)
        finally:
            conn.close()
        storage_config.set_backend(data_dir, name, "sqlite")


if __name__ == "__main__":
    cut_over(*sys.argv[1:])
