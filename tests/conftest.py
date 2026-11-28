from pathlib import Path

import pytest

from lifeboard.common.storage import LocalStore

FIXTURES_DIR = Path(__file__).parent / "fixtures" / "widgets"


@pytest.fixture(autouse=True)
def isolated_aws_environment(tmp_path_factory, monkeypatch) -> None:
    """Keep tests from reading the developer's AWS config, credentials, or profile.

    Dummy static credentials let boto3 clients be constructed without any
    network call or login provider; no test is allowed to reach real AWS.
    """
    empty = tmp_path_factory.mktemp("aws") / "empty"
    empty.touch()
    for var in ("AWS_PROFILE", "AWS_DEFAULT_PROFILE", "AWS_SESSION_TOKEN"):
        monkeypatch.delenv(var, raising=False)
    monkeypatch.setenv("AWS_CONFIG_FILE", str(empty))
    monkeypatch.setenv("AWS_SHARED_CREDENTIALS_FILE", str(empty))
    monkeypatch.setenv("AWS_ACCESS_KEY_ID", "testing")
    monkeypatch.setenv("AWS_SECRET_ACCESS_KEY", "testing")
    monkeypatch.setenv("AWS_DEFAULT_REGION", "us-east-1")


@pytest.fixture
def local_store(tmp_path, monkeypatch) -> LocalStore:
    """A LocalStore that ``store_from_env()`` also resolves to, as in local dev."""
    monkeypatch.setenv("LIFEBOARD_STORE", f"local:{tmp_path}")
    return LocalStore(tmp_path)
