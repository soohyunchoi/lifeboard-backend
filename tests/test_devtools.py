from datetime import UTC, datetime

import pytest

from devtools.fixtures import available_fixtures, seed
from devtools.functions import FUNCTIONS, NODE_RUNNER, invoke, node_command
from infra.lifeboard_stack import RENDER, WIDGETS, render_environment
from lifeboard.common.storage import (
    Audience,
    LocalStore,
    frame_image_key,
    read_frame_manifest,
    read_widget_payload,
)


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


def test_invoke_runs_python_handler_in_process(local_store):
    seed(local_store.root, ["surf"])

    with pytest.raises(NotImplementedError):
        invoke("todos")


def test_render_runs_the_node_cli():
    command = node_command(RENDER)

    assert command[0] == str(NODE_RUNNER)
    assert command[1].endswith("renderer/src/lambda/cli.ts")


@pytest.mark.skipif(not NODE_RUNNER.exists(), reason="renderer dependencies not installed")
def test_render_publishes_frames_python_can_read(local_store, monkeypatch):
    """End to end: fixtures in, frames out, manifests valid under the Python contract."""
    for key, value in render_environment().items():
        monkeypatch.setenv(key, value)
    monkeypatch.setenv("TIMEZONE", "America/New_York")
    seed(local_store.root)

    every_spot = {"b90": True, "b67": True}
    assert invoke("render") == {"device": every_spot, "public": every_spot}
    for audience in Audience:
        for spot in (None, "b90", "b67"):
            manifest = read_frame_manifest(local_store, audience, spot)
            assert manifest is not None
            assert (manifest.width, manifest.height) == (1200, 1600)
            assert local_store.path_for(frame_image_key(audience, spot)).exists()
        # the original path carries the default spot
        assert read_frame_manifest(local_store, audience) == read_frame_manifest(
            local_store, audience, "b90"
        )

    # Unchanged input: nothing is drawn again.
    none = {"b90": False, "b67": False}
    assert invoke("render") == {"device": none, "public": none}
