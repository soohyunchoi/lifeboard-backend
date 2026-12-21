"""The local dev loop: schedule functions, hot-reload code, and serve frames.

A single loop thread runs all functions, one at a time, so handlers never race
on the local store. ``watchfiles`` both detects edits (to the Python Lambda code
and to the Node renderer's sources and assets) and provides the roughly 1 s tick
that drives the scheduler.
"""

from __future__ import annotations

import logging
import time
from dataclasses import dataclass
from pathlib import Path

from watchfiles import DefaultFilter, watch

from devtools.environment import LAMBDA_ROOT, RENDERER_ROOT
from devtools.fixtures import available_fixtures, seed
from devtools.functions import invoke, reload_lambda_code
from devtools.server import start_frame_server
from infra.lifeboard_stack import RENDER, WIDGETS, FunctionSpec

logger = logging.getLogger(__name__)

TICK_MS = 1000

# Everything whose edits should re-run the functions. Renderer assets count too:
# a new font or background changes the frame.
WATCHED_PATHS = (LAMBDA_ROOT, RENDERER_ROOT / "src", RENDERER_ROOT / "assets")


@dataclass
class _Job:
    spec: FunctionSpec
    interval_s: float
    next_run: float = 0.0  # Monotonic time; 0 means "run on the first tick".


def serve(*, store_root: Path, port: int, fixtures: bool, speed: float) -> None:
    """Run until interrupted.

    Args:
        store_root: Local store directory (frames are served from its ``display/``).
        port: Port for the frame server.
        fixtures: If true, skip live widgets and render seeded fixture data only.
        speed: Divides every schedule interval, e.g. 10 runs render every 12 s.
    """
    server = start_frame_server(store_root / "display", port)
    specs = (RENDER,) if fixtures else (*WIDGETS, RENDER)
    # Widgets precede render in this list, so a tick that runs both renders fresh data.
    jobs = [_Job(spec, spec.schedule.to_seconds() / speed) for spec in specs]

    mode = "fixtures" if fixtures else "live"
    logger.info("serving frames at http://localhost:%d/public/frame.json (%s mode)", port, mode)
    for job in jobs:
        logger.info("  %-7s every %.0fs", job.spec.name, job.interval_s)

    try:
        for changes in watch(
            *(path for path in WATCHED_PATHS if path.exists()),
            watch_filter=DefaultFilter(),
            rust_timeout=TICK_MS,
            yield_on_timeout=True,
        ):
            now = time.monotonic()
            if changes:
                logger.info("code changed; reloading and re-running everything")
                reload_lambda_code()
                for job in jobs:
                    job.next_run = now
            for job in jobs:
                if now >= job.next_run:
                    job.next_run = now + job.interval_s
                    _run_job(job.spec, store_root, fixtures=fixtures)
    except KeyboardInterrupt:
        logger.info("stopping")
    finally:
        server.shutdown()


def _run_job(spec: FunctionSpec, store_root: Path, *, fixtures: bool) -> None:
    """Run one function, logging failures instead of raising.

    Matches production, where a failed run leaves the previous output in place
    and the next scheduled run tries again.
    """
    if spec is RENDER and fixtures:
        # Re-stamp fixtures before each render so they never show as stale.
        seed(store_root)
    started = time.perf_counter()
    try:
        result = invoke(spec.name)
    except NotImplementedError:
        if spec.name in available_fixtures():
            seed(store_root, [spec.name])
            logger.info("%s not implemented yet; seeded its fixture instead", spec.name)
        else:
            logger.warning("%s not implemented yet and has no fixture", spec.name)
        return
    except Exception:
        logger.exception("%s failed", spec.name)
        return
    elapsed_ms = (time.perf_counter() - started) * 1000
    logger.info("%s ok in %.0f ms%s", spec.name, elapsed_ms, f" -> {result}" if result else "")
