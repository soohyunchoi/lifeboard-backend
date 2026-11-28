import pytest

from lifeboard.common.secrets import MissingSecretError, get_secret, local_env_var


def test_local_secret_comes_from_environment(local_store, monkeypatch):
    monkeypatch.setenv("LIFEBOARD_TODOS_API_TOKEN", "t0ken")

    assert get_secret("todos", "api-token") == "t0ken"


def test_missing_local_secret_names_the_variable(local_store):
    with pytest.raises(MissingSecretError, match=local_env_var("surf", "key")):
        get_secret("surf", "key")
