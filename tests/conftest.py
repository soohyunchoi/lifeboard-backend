from pathlib import Path

import pytest

from lifeboard.common.storage import LocalStore

FIXTURES_DIR = Path(__file__).parent / "fixtures" / "widgets"


@pytest.fixture
def local_store(tmp_path, monkeypatch) -> LocalStore:
    """A LocalStore that ``store_from_env()`` also resolves to, as in local dev."""
    monkeypatch.setenv("LIFEBOARD_STORE", f"local:{tmp_path}")
    return LocalStore(tmp_path)
