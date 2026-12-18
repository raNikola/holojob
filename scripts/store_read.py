"""`read_store(path)` for the owner's scripts: the store's document from the database when the path is a store that lives there, else the file
(python/storage/master.py `read_json`)."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "python"))

from storage import master  # noqa: E402

read_store = master.read_json
