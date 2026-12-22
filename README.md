# lifeboard-backend

The AWS backend for **Lifeboard**, an always-on dashboard for everyday life shown on a
Pimoroni Inky Impression 13.3" e-ink panel driven by an ESP32. The same frames also
appear on [soohyunchoi.com](https://www.soohyunchoi.com) as an interactive 3D simulator.

This repo holds the infrastructure (AWS CDK, Python), the Python Lambda functions that
gather data, and the Node/TypeScript Lambda that renders frames. The device firmware lives in
[`lifeboard-display`](https://github.com/soohyunchoi/lifeboard-display).

> **Hard requirement: this must run essentially free.** Every resource is chosen to
> stay inside the AWS always-free tier; the target is well under $1 a month. Read
> [Cost](#cost) before adding anything to the stack.

## How it works

```
EventBridge (rate) ─▶ widget Lambdas ─▶ s3://bucket/widgets/<name>.json        (Python)
                                        s3://bucket/widget-state/<name>.json   (private, surf only)
EventBridge (rate) ─▶ render Lambda  ─▶ s3://bucket/display/{device,public}/spots/{b90,b67}/{latest.png,frame.json}
                      (Node)            s3://bucket/display/{device,public}/spots.json  (spot index)
                                        s3://bucket/display/{device,public}/{latest.png,frame.json}  (default spot)
                                        s3://bucket/render-state/<audience>/<spot>.json  (private)
                                                     │
                     CloudFront (OAC, display/ only) ◀┘
                       ├─ /device/*  needs X-Lifeboard-Key ◀── ESP32
                       └─ /public/*  open + CORS           ◀── website simulator
```

- **Widgets** are small, independent Lambdas. Each fetches one data source on its own
  schedule and publishes a versioned JSON envelope (`WidgetPayload`) to S3.
- **Render** (`renderer/`, Node 22) reads the `surf` and `todos` payloads and draws the
  surf dashboard designed in Figma, reusing its TypeScript template (Satori + resvg). It
  adapts the payloads into the design's render payload, renders it at the panel's native
  1600×1200, snaps every pixel to the six Spectra 6 colors, and rotates the result 90°
  clockwise into the 1200×1600 PNG the firmware streams 1:1 to the landscape-mounted
  board. The **device** frame is the full dashboard. The **public** frame has private
  data redacted (todos show a count only). Each frame has a `frame.json` manifest with its
  hash. An unchanged image is not re-uploaded.
- **Most renders are skipped.** Every clock-derived string on the frame comes from data
  times, so the frame changes only when data does (or at sunset and first light). The
  renderer fingerprints its input (the adapted render payload plus its own code and
  assets) in `render-state/`; when the fingerprint is unchanged it skips drawing and only
  rewrites the manifest heartbeat.
- **Clients** poll `frame.json` and fetch the PNG only when the hash changes. See
  [`docs/display-contract.md`](docs/display-contract.md), which is the interface shared
  with the firmware and the website.

Widgets and the renderer communicate only through S3, never by direct invocation. A
widget that fails leaves its last payload in place, and the frame shows it as stale
rather than blanking the screen. A widget may also read back its own last payload, so
when only some of its sources fail it can carry those sections forward (marked stale)
while publishing fresh data for the rest. This is the only cache: widgets keep no other
state.

### Widgets

| Widget   | Source (planned)                     | Cadence |
| -------- | ------------------------------------ | ------- |
| `todos`  | TBD                                  | 5 min   |
| `subway` | MTA GTFS-Realtime (free, no key)     | 2 min   |
| `surf`   | NYC Surf Co, NDBC buoy 44065, NWS KJFK, NOAA CO-OPS tides, Open-Meteo (all free, no key); Surfline optional | 1 hour  |
| `render` | Draws `surf` and `todos` (subway is not on the current design) | 2 min |

`surf` fetches its sources in parallel under a 40 s deadline, and one failing source
costs only its own section. Surfline is **on** in AWS (`SURFLINE_ENABLED=true` in the surf
`FunctionSpec`'s `environment`). Its API sits behind bot protection, so a refusal (HTTP
403 or 429) is expected now and then; it marks only `surfline-b90` as failed and the rest
of the payload still publishes. Its access token is optional: without one, Surfline is
called anonymously (a shorter forecast) and the run logs a warning. Local runs leave
Surfline off unless `.env.local` sets `SURFLINE_ENABLED=true`.

NYC Surf Co and Surfline are third-party sites, so their requests are capped per hour
across runs: 4 to NYC Surf Co (one hourly run sends 2) and 21 to Surfline (one run sends
7), set in `REQUEST_LIMITS` in `lambdas/lifeboard/widgets/surf/config.py`. A run reserves
a source's full request count in `widget-state/surf.json` before fetching, and skips the
source if the reservation would exceed its cap. A skipped source fails like any other
(`RateLimitedError` in the run's `failures`, listed under `rate_limited`) and its sections
carry forward. Capped sources are never retried within a run. If the ledger can't be
read or saved, capped sources are skipped for that run rather than fetched uncounted. The
caps also apply to `make dev-live` and manual `make run FN=surf` runs, which share the
local store's ledger.

The `todos` and `subway` handlers are still stubs. Without a `todos` payload the
dashboard's todo panel shows its empty state.

From sunset until first light (by the render clock, in `TIMEZONE`), the "now" conditions
show the next dawn forecast instead of current conditions.

### Adding a widget

1. Create `lambdas/lifeboard/widgets/<name>/handler.py` that publishes a `WidgetPayload`.
2. Add `lambdas/requirements/<name>.txt` (it may contain only a comment) and a fixture,
   `tests/fixtures/widgets/<name>.json`.
3. Add a `FunctionSpec` to `WIDGETS` in `infra/lifeboard_stack.py`.
4. If its data is private, add a redactor to `PUBLIC_REDACTORS` in
   `renderer/src/lambda/redaction.ts`. Widgets without one are published as is.
5. Teach the renderer to draw it: add it to `FRAME_WIDGETS`
   (`renderer/src/lambda/config.ts`), to `FrameInput` and `adapt` (`renderer/src/adapt/`),
   and to the design in Figma and `renderer/src/template/`.

## Repository layout

```
app.py, ci_app.py          CDK entry points: application stack, one-time CI role stack
cdk.json                   CDK config; non-secret settings under context.lifeboard
infra/                     Stacks, Lambda bundling, CloudFront function source
lambdas/                   Python Lambda code root, packaged into every widget function
  lifeboard/common/        Contracts (WidgetPayload, FrameManifest), storage, secrets
  lifeboard/widgets/       One package per widget
  requirements/<name>.txt  Per-function runtime dependencies
renderer/                  Render Lambda (npm package, Node 22, TypeScript)
  src/adapt/               Widget payloads -> the design's render payload
  src/template/            The Figma design as a Satori template
  src/encode/, src/frame/  Six-ink snapping, rotation, PNG encoding
  src/lambda/              Handler, storage, redaction, publishing, render state, local CLI
  assets/                  Fonts, backgrounds, map; shipped in the Lambda asset
  test/                    vitest suites (test/lambda/ for the Lambda side)
devtools/                  Local runner and dev server (not deployed)
tests/                     Python unit, devtools, and CDK template tests; widget fixtures
docs/                      Display contract and cross-repo handoff docs
```

## Local development

Requires Python 3.13+ and Node.js 22+. Docker is **not** required: Python dependencies are
bundled locally from prebuilt Linux/ARM wheels, and the renderer is bundled with esbuild
plus the prebuilt linux-arm64 binary of its rasterizer (`@resvg/resvg-js`).

```sh
make install         # .venv + Python deps + pinned CDK CLI + renderer npm packages
make test            # pytest, renderer typecheck and vitest; no AWS or network needed
make lint            # ruff check + format check (make fmt to fix)
```

### Running functions

Locally, functions run against a **local store**: `.local/bucket/`, which mirrors the S3
key layout. Python widgets run in-process; the renderer runs as a child process
(`renderer/src/lambda/cli.ts` through `tsx`) with the same environment. Nothing touches
AWS.

```sh
make seed            # write fixture payloads for every widget
make run FN=render   # render once; prints the paths of the frames written
                     # (a second run with unchanged input skips drawing)
make run FN=subway   # run a single widget
```

### Dev loop

```sh
make dev             # fixture data, offline
make dev SPEED=10    # same, but render every 12 s instead of every 2 min
make dev-live        # call real data sources; unimplemented widgets fall back to fixtures
```

This runs every function on its production schedule, **re-runs immediately when code
under `lambdas/`, `renderer/src/`, or `renderer/assets/` changes**, and serves frames at `http://localhost:8787` using the same
paths as production (`/public/frame.json`, `/public/latest.png`, and the `/device/`
equivalents). The website simulator points at this URL in development. Open
`http://localhost:8787/device/latest.png` to see the raw frame (stored rotated 90°
clockwise; see [Orientation](docs/display-contract.md#orientation)).

### Configuration

Non-secret settings live in `cdk.json` under `context.lifeboard`:

| Key              | Purpose                                                  |
| ---------------- | -------------------------------------------------------- |
| `timezone`       | IANA zone used for "today" and displayed times            |
| `allowedOrigins` | Origins allowed to fetch `/public/*` from the browser     |
| `github`         | Repository (name and numeric IDs) trusted by the CI deploy role |

Secrets and personal details come from the environment, never from git:

| Variable                 | Used by        | Purpose |
| ------------------------ | -------------- | ------- |
| `LIFEBOARD_DEVICE_KEY`   | deploy         | Shared secret the ESP32 sends as `X-Lifeboard-Key`; 16–128 chars of `[A-Za-z0-9_-]` |
| `LIFEBOARD_BUDGET_EMAIL` | deploy         | Optional; creates a $1/month AWS Budget alert to this address |
| `LIFEBOARD_<WIDGET>_<NAME>` | local runs  | Local value of the widget secret `<name>`, e.g. `LIFEBOARD_TODOS_API_TOKEN` |

Widget secrets in use:

| Secret (SSM path)                         | Required | Purpose |
| ----------------------------------------- | -------- | ------- |
| `/lifeboard/surf/surfline-access-token`   | No       | Surfline session token for a longer forecast. Optional: until the parameter exists, Surfline is called anonymously |

Put local values in `.env.local`, which is git-ignored and loaded by `devtools`. In AWS,
widget secrets are **SSM Parameter Store** `SecureString` parameters at
`/lifeboard/<widget>/<name>`. Create them by hand; each widget can read only its own path.
Standard parameters are free, while Secrets Manager costs $0.40 per secret per month.

## CI/CD

GitHub Actions deploys with **OIDC**: no AWS keys are stored in GitHub.

- **`ci.yml`** runs on pull requests: lint, tests, and `cdk synth`, including real asset
  bundling.
- **`deploy.yml`** runs on every push to `main`. It runs CI, then deploys the `Lifeboard`
  stack from the `production` environment.

The deploy role (`infra/ci_stack.py`) trusts only this repo's `production` environment.
Its only permission is assuming the CDK bootstrap roles. It is deployed by hand,
separately from the app, so the pipeline can never widen its own access.

### One-time setup

1. Check that `github` in `cdk.json` matches the repository. The numeric IDs come from
   `gh api repos/<owner>/<repo>/actions/oidc/customization/sub`. Then, with admin
   credentials for the target account and region:
   ```sh
   make bootstrap-ci   # cdk bootstrap + LifeboardCi stack; prints DeployRoleArn
   ```
   If the account already has a GitHub OIDC provider, set `GITHUB_OIDC_PROVIDER_ARN`
   first so the stack reuses it.
2. In GitHub, go to **Settings → Environments** and create `production`. Optionally add
   protection rules, such as required reviewers or `main` only.
3. Under **Settings → Secrets and variables → Actions**, add:
   - Variables: `AWS_DEPLOY_ROLE_ARN` (from step 1) and `AWS_REGION`.
   - Secrets: `LIFEBOARD_DEVICE_KEY` (generate one with
     `python3 -c "import secrets; print(secrets.token_urlsafe(32))"`) and, optionally,
     `LIFEBOARD_BUDGET_EMAIL`.
4. Push to `main`. The deploy job summary shows `DisplayBaseUrl`. Set that as the
   website's `LIFEBOARD_BASE_URL` repo variable, and configure it (with the device key) in
   the firmware.

To deploy manually instead, run `LIFEBOARD_DEVICE_KEY=... make deploy` with AWS
credentials.

## Cost

Monthly usage at the default cadences (30.4 days), from the `FunctionSpec`s and
durations measured with `devtools`. Lambda figures convert a local run to arm64 at the
function's memory, where CPU is about 1 vCPU per 1,769 MB.

| Function | Schedule | Memory  | Invocations | Est. duration | GB-s  | S3 requests |
| -------- | -------- | ------- | ----------- | ------------- | ----- | ----------- |
| `render` | 2 min    | 1024 MB | 21.9k       | ~0.3 s skipped; ~6–12 s when the input changed (~1k runs) | ~17k | 14 GET per run; 6 heartbeat PUT every 3rd run; +16 PUT per changed input |
| `subway` | 2 min    | 128 MB  | 21.9k       | ~0.3 s (stub) | ~0.8k | 1 PUT per run, once implemented |
| `todos`  | 5 min    | 128 MB  | 8.8k        | ~0.3 s (stub) | ~0.3k | 1 PUT per run, once implemented |
| `surf`   | 1 hour   | 128 MB  | 0.7k        | ~5–8 s        | ~0.7k | 2 GET + 2 PUT per run (payload and request ledger) |
| **Total** |         |         | **~53k**    |               | **~19k** | |

`render` keeps a frame per audience and spot (2 × 2), plus the default spot's copy at
the original paths. Each run reads two payloads and, per audience, each spot's
render-state record and manifests and the spot index. When a frame's input is unchanged,
which is all but about 1k runs a month (hourly surf updates plus sunset and first light),
it skips drawing; a manifest's heartbeat is rewritten only once it is 6 minutes old,
so the six manifests cost what two did when every run rewrote them. A real render takes
about 1 s of CPU per frame on a laptop (one per spot, or two when todos differ between
audiences, since redaction makes the public input different) and peaks
around 350 MB, so 1,024 MB buys CPU more than memory; below 1,769 MB, less memory means
a proportionally longer render at about the same GB-s. The deployment package is about
3.8 MB zipped (9.5 MB unzipped: the bundle, the linux-arm64 rasterizer, and the assets).
`surf` waits on the network (about 1 s of wall time locally, 300 ms of CPU, 57 MB peak),
so 128 MB is enough.

| Service              | Usage                                   | Free tier (always free)      | Cost       |
| -------------------- | --------------------------------------- | ---------------------------- | ---------- |
| Lambda               | ~53k requests, ~19k GB-s (arm64)        | 1M requests, 400k GB-s       | $0         |
| EventBridge          | Scheduled rules                         | Free                         | $0         |
| CloudFront           | Device + website polling                | 1 TB, 10M requests           | $0         |
| CloudFront Functions | ~22k device requests                    | 2M invocations               | $0         |
| SSM Parameters       | Standard tier, ≤730 reads               | Free                         | $0         |
| CloudWatch Logs      | <100 MB ingested, 7-day retention       | 5 GB                         | $0         |
| AWS Budgets          | 1 budget                                | First 2 free                 | $0         |
| GitHub Actions       | ~5 min per push                         | Free for public repos; 2,000 min for private | $0 |
| S3 storage           | <1 MB of frames and state, plus Lambda assets in the CDK bootstrap bucket | n/a | <$0.01 |
| S3 PUT               | ~94k (render ~60k, subway 22k, todos 9k, surf 1.5k) | 2k for 12 months only, then $0.005 per 1k | **~$0.47** |
| S3 GET               | ~350k (render 307k, CloudFront origin fetches ≤44k for a device polling every 2 min, website, surf 1.5k) | 20k for 12 months only, then $0.0004 per 1k | **~$0.14** |
| **Total**            |                                         |                              | **~$0.60–0.65 a month** |

S3 requests are the only real cost. Render rewrites each manifest's heartbeat every
6 minutes, and uploads a PNG and its render-state record only when that frame's input
changed. Each added spot costs about $0.07 a month (its reads every run and its share of
heartbeats).
The biggest levers are slower render or subway cadences.

Rules for keeping it free:

- **No** NAT gateways, VPCs, ALBs, API Gateway, RDS, Secrets Manager, WAF, or provisioned
  concurrency.
- Every log group needs bounded retention.
- Prefer slower schedules; the panel refreshes slowly anyway.
- Set `LIFEBOARD_BUDGET_EMAIL` so a mistake shows up as an email rather than a bill.

## Related

- [`docs/display-contract.md`](docs/display-contract.md): URLs, `frame.json`, palette,
  and the polling protocol shared with the firmware and the website.
- [`docs/handoff/website-simulator.md`](docs/handoff/website-simulator.md): the brief for
  the 3D simulator on soohyunchoi.com.

## Open questions

- **Todo source.** Not chosen yet.
