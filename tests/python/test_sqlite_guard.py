"""The WAL-reset version check: the same cases in both runtimes (tests/fixtures/sqlite-wal-reset.json), backport lines included."""

import json
from pathlib import Path

import pytest

from storage import sqlite_guard

CASES = json.loads((Path(__file__).resolve().parents[1] / "fixtures" / "sqlite-wal-reset.json").read_text())["cases"]


@pytest.mark.parametrize("version,affected", CASES)
def test_the_version_check(version, affected):
    assert sqlite_guard.is_affected(version) is affected


def test_the_image_python_of_bookworm_is_affected_and_the_host_and_node_are_not():
    assert sqlite_guard.is_affected("3.40.1") and not sqlite_guard.is_affected("3.53.1") and not sqlite_guard.is_affected("3.54.1")
