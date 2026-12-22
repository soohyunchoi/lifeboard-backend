# CLAUDE.md

Guidance for Claude Code when working in this repository.

## Project

Backend for Lifeboard, an e-ink dashboard (Pimoroni Inky Impression 13.3", Spectra 6,
1600×1200 native, mounted in landscape) driven by an ESP32. Frames are the 1600×1200
design rotated 90° clockwise into a 1200×1600 PNG, which the firmware shows 1:1. The same
frames are shown publicly by a 3D simulator on soohyunchoi.com. This repo is AWS CDK
(Python), Python widget Lambdas, and a Node/TypeScript render Lambda (`renderer/`). See
README.md for the architecture.

The frame's visual design is tracked in Figma ("Surf Dashboard — Inky Impression 13.3"):
https://www.figma.com/design/ZbftSFnw89zTDSUfwsRvL0/Surf-Dashboard-%E2%80%94-Inky-Impression-13.3?node-id=0-1
Check it before changing what a panel draws, and keep the two in step when graphics change;
the `update-design` skill (`.claude/skills/update-design/`) walks through the whole change.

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
  `renderer/src/lambda/redaction.ts`, before drawing. Any widget with personal
  content needs a `PUBLIC_REDACTORS` entry before it ships.
- **Widgets and render communicate only through storage**, using `WidgetPayload`. Render
  must not invoke widgets. Changing the envelope means bumping `SCHEMA_VERSION` (Python)
  and `WIDGET_SCHEMA_VERSION` (`renderer/src/lambda/contract.ts`) together.
- **Frames contain only the six Spectra 6 colors.** The renderer's ink encoder
  (`renderer/src/encode/`) snaps every pixel to them, so don't bypass it.
- **The frame changes only when its data does.** Clock-derived text comes from payload
  times, not the render clock, and the renderer skips drawing when the adapted render
  payload is unchanged (`renderer/src/lambda/renderState.ts`). Keep `adapt` deterministic.
- Handler code uses `store_from_env()` and `get_secret()` (Python) or `storeFromEnv()`
  (renderer), never the AWS SDK directly, so it runs unchanged in the local dev loop.
- Secrets live in SSM at `/lifeboard/<widget>/<name>` in AWS, or in `.env.local` locally;
  never in code, `cdk.json`, or Lambda env vars. Each function gets least-privilege IAM,
  and a widget may write (and read back, for carry-forward) only its own
  `widgets/<name>.json`, plus `widget-state/<name>.json` if its `FunctionSpec` sets
  `keeps_state` (private bookkeeping such as request caps; render never reads it).
- Third-party sites (NYC Surf Co, Surfline) are capped per hour in
  `REQUEST_LIMITS` (surf `config.py`), enforced across runs by
  `lifeboard/common/ratelimit.py`. Any new request to them must go through the metered
  fetcher and be counted in `plan_demands`.
- Never rename the `DisplayDistribution` construct; doing so changes the public URL.

## Layout

- `infra/lifeboard_stack.py`: the app stack. Functions are `FunctionSpec`s in
  `WIDGETS` and `RENDER`, and their schedules also drive the local dev loop.
  `render_environment()` is shared with devtools.
- `infra/ci_stack.py` and `ci_app.py`: the GitHub OIDC deploy role. Deployed by hand,
  never by the pipeline.
- `infra/bundling.py`: Lambda packaging. Python: local pip using Linux/ARM wheels, with
  Docker as a fallback. Renderer: esbuild bundle plus the linux-arm64 resvg binary and
  `renderer/assets/`, local only (needs `make install`, never Docker).
- `lambdas/` is the Python Lambda code root. Handlers are
  `lifeboard.<area>.<module>.handler`. Runtime dependencies go in
  `lambdas/requirements/<name>.txt`; boto3 is provided by the runtime.
- `lambdas/lifeboard/common/contract.py` still defines `FrameManifest`; the renderer's
  `manifestToJson` must stay byte-identical to its `to_json`.
- `renderer/`: npm package (Node 22, TypeScript). `src/adapt/` maps widget payloads to the
  design's render payload, `src/template/` is the design (Satori + resvg),
  `src/encode/` snaps to the six inks, and `src/lambda/` is the Lambda: storage,
  redaction, publishing, render-state fingerprints, `handler.ts`, and `cli.ts` for
  local runs.
- `devtools/`: `python -m devtools run|seed|serve`. Not deployed. Python functions run
  in-process; the renderer runs as `renderer/src/lambda/cli.ts` through tsx.
- `tests/fixtures/widgets/`: one fixture per widget, used by tests and `make dev`.

## Commands

```sh
make install         # Python venv, CDK CLI, renderer npm packages
make test            # pytest, renderer typecheck + vitest; no Docker, AWS, or network
make lint / make fmt # ruff (Python only)
make run FN=render   # Node renderer; writes .local/bucket/display/{device,public}/latest.png
make dev             # dev loop + frame server on :8787 (fixtures, hot reload)
make mockups         # upright design mockups per theme in renderer/out/mockups
make synth           # full synth incl. bundling; no Docker needed
```

Read rendered PNGs under `.local/bucket/display/` to check layout changes visually (they
are stored rotated 90° clockwise; the design reads upright when rotated back).
Never run `make deploy`, `cdk deploy`, `cdk destroy`, or `make bootstrap-ci` unless
asked.

## Conventions

- Python 3.13, type hints throughout, `from __future__ import annotations`. Ruff line
  length is 100.
- Renderer: TypeScript (strict), ES modules, vitest. Lambda-side tests live in
  `renderer/test/lambda/` and use in-memory or temp-directory stores, never S3.
- Widget handlers stay thin: fetch, reduce to what the screen shows, publish. Keep pure
  transformation logic in separate functions so it can be tested without I/O.
- Store times in payloads as UTC (ISO 8601 or epoch seconds); convert to `TIMEZONE` only
  when drawing. Prefer absolute times on screen ("as of 14:02") over relative ones, so
  unchanged data yields an unchanged frame.
- Tests use `LocalStore` (the `local_store` fixture), not moto. Infra changes need a
  matching assertion in `tests/test_stack.py`.
