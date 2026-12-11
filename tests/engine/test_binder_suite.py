"""Include the binder tests in the repository's unittest discovery command."""
import unittest
from pathlib import Path


def load_tests(loader, tests, pattern):
    directory = str(Path(__file__).resolve().parents[1] / "python")
    # A fresh loader: Python 3.10 rejects a nested discover with a different top-level directory.
    tests.addTests(unittest.TestLoader().discover(directory, pattern="test_binders_v5.py", top_level_dir=directory))
    return tests
