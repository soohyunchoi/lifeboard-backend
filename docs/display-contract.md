# Display contract

This is the interface between the Lifeboard backend and everything that shows its frames:
the ESP32 firmware (`lifeboard-display`) and the website simulator (`soohyunchoi.com`).
**This file is the source of truth.** Changing a path or the `frame.json` shape means
updating this document and bumping `schema_version`.

## Base URLs

| Environment | Base URL                                                    |
| ----------- | ----------------------------------------------------------- |
| Local dev   | `http://localhost:8787` (`make dev` in `lifeboard-backend`)  |
| Production  | The `DisplayBaseUrl` output of the `Lifeboard` stack (`https://<id>.cloudfront.net`) |

## Audiences

Each render produces one frame per audience:

| Audience | Paths                                        | Access                                   | Content                                         |
| -------- | -------------------------------------------- | ---------------------------------------- | ----------------------------------------------- |
| `public` | `/public/frame.json`, `/public/latest.png`   | Open; CORS for allowed origins           | Private data redacted (e.g. todos show a count only) |
| `device` | `/device/frame.json`, `/device/latest.png`   | Requires header `X-Lifeboard-Key: <key>` (403 otherwise) | The full frame                    |

- Anything outside `/public/` requires the device key, so new paths are private by default.
- CORS origins allowed on `/public/*` in production: `https://www.soohyunchoi.com`,
  `https://soohyunchoi.com`, and `http://localhost:3000`. These are configured in
  `cdk.json` under `allowedOrigins`. The local dev server allows `*` and doesn't check the
  device key.

## Orientation

The board is mounted in **landscape**, and the dashboard is designed at the panel's
native 1600×1200. `latest.png` is that landscape design **rotated 90° clockwise** into a
**1200×1600** image, which is how the firmware expects to receive a frame: it maps
pixels 1:1 onto the panel (optionally flipped 180°), so the design appears upright on
the mounted board with no rotation on the device.

Simulators and anyone else displaying `latest.png` should **rotate it 90°
counter-clockwise** to show the dashboard upright, as a 1600×1200 landscape image.

`width` and `height` in `frame.json` describe the stored image (1200×1600), not the
upright design. `schema_version` remains 1, because the firmware rejects any other
version.

## `frame.json`

```json
{
  "schema_version": 1,
  "generated_at": "2026-11-27T23:10:00+00:00",
  "rendered_at": "2026-11-27T23:14:00+00:00",
  "sha256": "9a5104a9888b2130748a1567a7df8e9ce5d80e33155d85a7777255aa49d9ef5d",
  "width": 1200,
  "height": 1600,
  "palette": "spectra6",
  "image": "latest.png"
}
```

| Field            | Meaning |
| ---------------- | ------- |
| `schema_version` | Contract version. Clients should treat an unknown version as "offline", not crash. |
| `generated_at`   | When the image content last changed (UTC, ISO 8601). |
| `rendered_at`    | Heartbeat: when the renderer last ran, even if the image was unchanged. If it is older than about 10 minutes, the backend has stalled. |
| `sha256`         | Hex SHA-256 of `latest.png`. Use it to detect a new frame. |
| `width`, `height` | Size of the stored image in pixels: **1200×1600**. The design it holds is landscape, rotated 90° clockwise (see [Orientation](#orientation)). Read these values rather than hard-coding them. |
| `palette`        | `spectra6`: every pixel is exactly one of the colors below. |
| `image`          | Image file name, relative to the manifest's directory. |

**Palette (`spectra6`)**, as exact RGB values in the PNG:

| Name   | RGB             |
| ------ | --------------- |
| black  | `0, 0, 0`       |
| white  | `255, 255, 255` |
| red    | `255, 0, 0`     |
| yellow | `255, 255, 0`   |
| green  | `0, 255, 0`     |
| blue   | `0, 0, 255`     |

These are the panel's logical colors. A simulator should remap them to how the physical
panel looks; the real panel's colors are much more muted.

## Polling protocol

1. Poll `<base>/<audience>/frame.json` (about 260 bytes). Pick an interval that suits the
   client; the backend renders every 2 minutes, so polling faster than about every 30 s
   gains nothing.
2. When `sha256` differs from the last one you saw, fetch
   `<base>/<audience>/latest.png?v=<sha256>`. The `v` query string is part of the CDN
   cache key, so a new hash always gets the new image, never a stale cached copy.
3. Ordering guarantee: the renderer writes the PNG before the manifest. A manifest's
   `sha256` therefore always refers to an image that already exists.

Instead, the device may fetch `/device/latest.png` directly with `If-None-Match`. The CDN
returns `304` when the image is unchanged.

## Caching

| Object       | `Cache-Control` | CDN TTL bounds |
| ------------ | --------------- | -------------- |
| `frame.json` | `max-age=15`    | 0 s to 5 min   |
| `latest.png` | `max-age=60`    | 0 s to 5 min   |
