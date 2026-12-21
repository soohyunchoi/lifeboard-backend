# CLAUDE.md

Guidance for Claude Code when working in this repository.

## Project

Backend for Lifeboard, an e-ink dashboard (Pimoroni Inky Impression 13.3", Spectra 6,
1600×1200 native, mounted in portrait so frames are 1200×1600) driven by an ESP32. The same frames are shown publicly by a 3D simulator on
soohyunchoi.com. This repo is AWS CDK (Python) plus Python Lambdas. See README.md for the
architecture.

The frame's visual design is tracked in Figma ("Surf Dashboard — Inky Impression 13.3"):
https://www.figma.com/design/ZbftSFnw89zTDSUfwsRvL0/Surf-Dashboard-%E2%80%94-Inky-Impression-13.3?node-id=0-1
Check it before changing what a panel draws, and keep the two in step when graphics change.

Related repos (siblings of this directory):
- `lifeboard-display`: ESP32 firmware. It fetches `/device/*` with `X-Lifeboard-Key`.
- `soohyunchoi.com-2.0`: personal site. Its simulator fetches `/public/*`. The brief for
  it is `docs/handoff/website-simulator.md`.

## Non-negotiables

- **It must stay essentially free.** Before adding or changing any AWS resource, check it
  against the Cost section of the README. Never add NAT gateways, VPCs, API Gateway, ALBs,
  RDS, Secrets Manager, WAF, provisioned concurrency, or log groups without retention. If
  a change adds recurring cost, say so explicitly and get approval first.
- **`docs/display-contract.md` is a cross-repo interface.** Changing a frame path,
  `frame.json` field, palette, CORS origin, or caching behavior means updating that doc
  and bumping `FRAME_SCHEMA_VERSION`. Tell the user, because the firmware and website
  must change too.
- **The public frame must never contain private data.** Redact on payload data in
  `lambdas/lifeboard/render/redaction.py`, before drawing. Any widget with personal
  content needs a `PUBLIC_REDACTORS` entry before it ships.
- **Widgets and render communicate only through storage**, using `WidgetPayload`. Render
  must not invoke widgets. Changing the envelope means bumping `SCHEMA_VERSION`.
- **Frames contain only `SPECTRA6_PALETTE` colors.** `quantize_to_palette` enforces this,
  so don't bypass it.
- Handler code uses `store_from_env()` and `get_secret()`, never boto3 directly, so it
  runs unchanged in the local dev loop.
- Secrets live in SSM at `/lifeboard/<widget>/<name>` in AWS, or in `.env.local` locally;
  never in code, `cdk.json`, or Lambda env vars. Each function gets least-privilege IAM,
  and a widget may write (and read back, for carry-forward) only its own
  `widgets/<name>.json`.
- Never rename the `DisplayDistribution` construct; doing so changes the public URL.

## Layout

- `infra/lifeboard_stack.py`: the app stack. Functions are `FunctionSpec`s in
  `WIDGETS` and `RENDER`, and their schedules also drive the local dev loop.
  `render_environment()` is shared with devtools.
- `infra/ci_stack.py` and `ci_app.py`: the GitHub OIDC deploy role. Deployed by hand,
  never by the pipeline.
- `infra/bundling.py`: Lambda packaging (local pip using Linux/ARM wheels, with Docker as
  a fallback).
- `lambdas/` is the Lambda code root. Handlers are `lifeboard.<area>.<module>.handler`.
  Runtime dependencies go in `lambdas/requirements/<name>.txt`; boto3 is provided by the
  runtime.
- `devtools/`: `python -m devtools run|seed|serve`. Not deployed.
- `tests/fixtures/widgets/`: one fixture per widget, used by tests and `make dev`.

## Commands

```sh
make test            # all tests; no Docker, AWS, or network
make lint / make fmt
make run FN=render   # writes .local/bucket/display/{device,public}/latest.png
make dev             # dev loop + frame server on :8787 (fixtures, hot reload)
make synth           # full synth incl. bundling; no Docker needed
```

Read rendered PNGs under `.local/bucket/display/` to check layout changes visually.
Never run `make deploy`, `cdk deploy`, `cdk destroy`, or `make bootstrap-ci` unless
asked.

## Conventions

- Python 3.13, type hints throughout, `from __future__ import annotations`. Ruff line
  length is 100.
- Widget handlers stay thin: fetch, reduce to what the screen shows, publish. Keep pure
  transformation logic in separate functions so it can be tested without I/O.
- Store times in payloads as UTC (ISO 8601 or epoch seconds); convert to `TIMEZONE` only
  when drawing. Prefer absolute times on screen ("as of 14:02") over relative ones, so
  unchanged data yields an unchanged frame.
- Tests use `LocalStore` (the `local_store` fixture), not moto. Infra changes need a
  matching assertion in `tests/test_stack.py`.
