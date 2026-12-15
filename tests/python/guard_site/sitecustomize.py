"""Loaded by a Python process a test starts (conftest.py puts this folder first on PYTHONPATH): that process gets the same real-data guard."""
import os
import sys

if os.environ.get("HOLOJOB_TEST_GUARD") == "1":
    sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    try:
        import real_data_guard

        real_data_guard.install()
    finally:
        sys.path.pop(0)
