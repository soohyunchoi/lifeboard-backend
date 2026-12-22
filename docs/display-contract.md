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

## Device overlay: battery

Both audiences' frames carry a **blank battery chip** in the header's top-right corner,
just right of the LIVE/STALE badge. The renderer draws only its static chrome; the device
fills in its own charge before refreshing the panel. The chip uses the same inks on every
theme, so the device never needs to know which theme is showing. A client that ignores
this section shows an empty battery, which is harmless. The geometry is fixed; moving it
is a breaking change for the firmware. The reference implementation is
`renderer/src/template/batterySlot.ts` (`drawBatteryLevel`), and `make mockups` previews it.

Coordinates are `[x, y, w, h]` in pixels. **Frame** coordinates index the stored
1200×1600 PNG (what the firmware decodes); **design** coordinates are the upright
1600×1200 dashboard. Design `(x, y)` is frame `(1199 − y, x)`, so a design rect
`[x, y, w, h]` is the frame rect `[1200 − y − h, x, h, w]`. If the firmware flips the
image 180° for mounting, draw into the frame buffer before that flip.

What the frame already contains:

| Part                   | Design `[x, y, w, h]` | Frame `[x, y, w, h]`   | Ink |
| ---------------------- | --------------------- | ---------------------- | --- |
| Chip                   | `[1474, 18, 94, 28]`  | `[1154, 1474, 28, 94]` | 2 px white frame, black inside |
| Battery body           | `[1482, 25, 30, 14]`  | `[1161, 1482, 14, 30]` | 2 px white outline, black inside |
| Terminal nub           | `[1512, 29, 2, 6]`    | `[1165, 1512, 6, 2]`   | white |
| Segment area (blank)   | `[1485, 28, 24, 8]`   | `[1164, 1485, 8, 24]`  | black |
| Percentage box (blank) | `[1520, 27, 40, 10]`  | `[1163, 1520, 10, 40]` | black |

What the device draws, using only the contract's palette colors:

1. **Segments.** Fill `n = ceil(percent / 20)` segments, clamped to 0–5. Segment `i`
   (0–4, filled from the left of the upright design, i.e. from the top of the frame) is
   design `[1485 + 5i, 28, 4, 8]`, frame `[1164, 1485 + 5i, 8, 4]`. Fill them **white**,
   or **red** when `percent <= 20`. Leave unfilled segments black.
2. **Percentage.** Draw `round(percent)` followed by `%` (e.g. `87%`, `100%`) in
   **white**, left-aligned at the percentage box's top-left. Glyphs are 5 rows tall, each
   glyph pixel is a 2×2 block, and glyphs are separated by one empty glyph column (2 px),
   so a digit advances 10 px and `%` 12 px; `100%` is exactly 40 px wide. The glyphs are
   Silkscreen's 8 px bitmaps (`#` is ink, `.` leaves black), rows top to bottom in the
   upright design:

   ```
   0 .##.  1 ##..  2 ###.  3 ###.  4 #.#.  5 ####  6 .##.  7 ####  8 .##.  9 .##.  % ##.#.
     #..#    .#..    ...#    ...#    #.#.    #...    #...    ...#    #..#    #..#    ##.#.
     #..#    .#..    .##.    .##.    ####    ###.    ###.    ..#.    .##.    .###    ..#..
     #..#    .#..    #...    ...#    ..#.    ...#    #..#    .#..    #..#    ...#    .#.##
     .##.    ###.    ####    ###.    ..#.    ###.    .##.    .#..    .##.    .##.    .#.##
   ```

   Glyph pixel `(col, row)` of a glyph whose left edge is at design x `gx` covers design
   `[gx + 2·col, 27 + 2·row, 2, 2]`, which is frame `[1171 − 2·row, gx + 2·col, 2, 2]`.
3. **Unknown charge.** Draw nothing; the empty battery reads as "no reading".

Touch only pixels inside the segment area and the percentage box. A full Spectra 6
refresh is slow and visible, so redraw for a battery change only when the segment count
changes (or on the next frame change), not for every percent.

The public frame keeps the chip blank. The website simulator may draw a level into it with
the same rules, or leave it empty.
