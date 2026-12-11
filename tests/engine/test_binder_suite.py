"""Include the binder tests in the repository's unittest discovery command."""
from pathlib import Path


def load_tests(loader, tests, pattern):
    directory = str(Path(__file__).resolve().parents[1] / "python")
    return loader.discover(directory, pattern="test_binders_v5.py", top_level_dir=directory)
