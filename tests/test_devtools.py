from datetime import UTC, datetime

from devtools.fixtures import available_fixtures, seed
from devtools.functions import FUNCTIONS, invoke
from infra.lifeboard_stack import RENDER, WIDGETS
from lifeboard.common.storage import LocalStore, read_widget_payload


def test_every_widget_has_a_fixture():
    # The fixture-mode dev loop and the website simulator depend on these.
    assert set(available_fixtures()) == {w.name for w in WIDGETS}


def test_seed_restamps_payloads(tmp_path):
    now = datetime(2030, 1, 1, tzinfo=UTC)

    seeded = seed(tmp_path, ["surf"], now=now)

    assert seeded == ["surf"]
    assert read_widget_payload(LocalStore(tmp_path), "surf").generated_at == now


def test_functions_registry_matches_stack():
    assert set(FUNCTIONS) == {w.name for w in WIDGETS} | {RENDER.name}


def test_invoke_runs_handler_in_process(local_store, monkeypatch):
    monkeypatch.setenv("WIDGETS", "surf")
    seed(local_store.root, ["surf"])

    assert invoke("render") == {"device": True, "public": True}
