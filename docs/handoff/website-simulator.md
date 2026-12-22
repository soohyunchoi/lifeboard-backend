# Handoff: Lifeboard e-ink simulator on soohyunchoi.com

**Audience:** an agent working in the personal website repo, `soohyunchoi.com-2.0`
(`/Users/sush/Documents/Software/soohyunchoi.com-2.0`).

**Source of truth for URLs, JSON, and colors:**
`/Users/sush/Documents/Software/lifeboard-backend/docs/display-contract.md`. Read it
first. Do not change anything in `lifeboard-backend`. If the contract needs to change, ask
the owner.

## What Lifeboard is

Lifeboard is a personal dashboard (todos, NYC subway arrivals, surf forecast) shown on a
**Pimoroni Inky Impression 13.3" e-ink panel** (E Ink Spectra 6, six colors) driven by
an **ESP32**, **mounted in landscape**. The dashboard is designed at the panel's native
1600×1200, and the PNG stores it rotated 90° clockwise as **1200×1600** (the layout the
firmware streams 1:1), so rotate it 90° counter-clockwise to show it upright; see
[Orientation](../display-contract.md#orientation). An AWS backend renders the dashboard
to a PNG every 2 minutes. The
physical display and this website both fetch that PNG from the same CloudFront
distribution. The website gets a redacted **public** frame, with todo text replaced by a
count.

## Goal

Add Lifeboard to the site as a portfolio project:

1. **Home page teaser.** A new section in `src/app/page.tsx`, placed with `WorkSection`
   and `BioSection` and styled like them. Its main feature is a **scroll-linked 3D product
   reveal in the style of an Apple ad** (spec below). It ends on a link to `/lifeboard`.
2. **`/lifeboard` page** (`src/app/lifeboard/page.tsx`): a large, freely rotatable 3D
   model showing the live public frame, plus a project write-up covering the architecture,
   the hardware, and how it stays free on AWS.

## Constraints from the existing site

- Next 13.5 with `output: "export"`, a static site on GitHub Pages; see `next.config.js`
  and `.github/workflows/deploy.yml`. **No server code and no API routes.** Everything
  runs in the browser.
- React 18.2. Use three.js with **React Three Fiber v8** (v9 requires React 19) and
  **drei v9**. Pin exact versions and check that peer dependencies resolve against React
  18.2 and Next 13.5 before you commit.
- Load the 3D canvas with `next/dynamic(() => import(...), { ssr: false })`. On the home
  page, mount it only when the section approaches the viewport; framer-motion
  `onViewportEnter` and viewport margins are already used on this site. three.js must not
  land in the initial bundle.
- Match the site's look and feel: Tailwind, the `#eeebe3` page background, fonts from
  `tailwind.config.js`, and the framer-motion easing used in
  `src/app/(sections)/worksection.tsx` (`popIn`). The site has a separate mobile
  path (`src/app/(sections)/mobilepage.tsx`, `src/hooks/useIsMobile.ts`); give it a
  suitable version too.

## Configuration

- Env var `NEXT_PUBLIC_LIFEBOARD_BASE_URL`:
  - Add `.env.development` with `NEXT_PUBLIC_LIFEBOARD_BASE_URL=http://localhost:8787`.
  - For production, read the GitHub repository variable `LIFEBOARD_BASE_URL` and pass it
    as `env:` on the `next build` step in `.github/workflows/deploy.yml`. The owner sets
    the value; it is the backend's `DisplayBaseUrl` stack output.
- Only ever request `${base}/public/...`. The site must never reference `/device/`.

## Data: `useLifeboardFrame()` hook

- Poll `${base}/public/frame.json` every 30 s with `fetch(url, { cache: "no-store" })`.
  The board shows two surf spots (Rockaway 90th and 67th); for a spot toggle, read
  `${base}/public/spots.json` and poll the selected spot's manifest instead. See
  [Spots](../display-contract.md#spots).
  Pause while `document.hidden`, and poll immediately when the tab becomes visible again.
  In development, allow a `?poll=<seconds>` query param to shorten the interval.
- When `sha256` changes, load `${base}/public/latest.png?v=${sha256}` as a texture with
  `crossOrigin = "anonymous"`. CORS is enabled server-side for the site's origins and for
  `http://localhost:3000`. Without `crossOrigin`, WebGL refuses the image.
- Return `{ imageUrl, sha256, generatedAt, renderedAt, status }`, where `status` is one of:
  - `"loading"`: no frame yet.
  - `"live"`: the last poll succeeded and `rendered_at` is under 10 minutes old.
  - `"stale"`: the poll succeeded but `rendered_at` is 10 or more minutes old (the backend
    has stalled).
  - `"offline"`: the fetch failed or `schema_version` is unknown.
- On errors, **keep the last good frame**. Never throw into React.

## 3D model: the bare Inky Impression 13.3"

Model the board as it ships, unframed, with an ESP32 mounted on the back, **standing in
landscape orientation** (wider than tall), in the panel's native geometry so the PCB
layout, connector side, and ESP32 position stay true to the real hardware. Rotate the
1200×1600 frame 90° counter-clockwise and map the resulting 1600×1200 image upright onto
the active area. Size the screen from `frame.json`'s `width` and `height` (swapped by the
rotation); don't hard-code them.

- **Front:** the e-ink panel, a thin border around the active area, and the edge of the
  panel's film/glass.
- **Back:** the Pimoroni PCB with mounting standoffs and screws, an ESP32 dev board
  mounted on it, and a short flex/ribbon cable, so spinning it shows real hardware.
- Use **procedural geometry** (rounded boxes, extrusions, instanced screws), driven by one
  `dimensions.ts` in millimetres: panel outline and thickness, active-area size and
  offset, PCB size, standoff positions and height, ESP32 board size and offset. Take
  starting values from Pimoroni's product page or datasheet, and mark every value
  `// TODO: verify with calipers`, because the owner will measure the real unit.
- Keep the mesh behind a `<DisplayModel />` component, so a GLTF could replace it later
  without touching the scene, lighting, or animation code.
- **Materials:** a matte PCB with subtle gold pads and silkscreen-like detail, metallic
  screws, and a light clearcoat on the panel film. Aim for realism with a modest
  polycount; it must stay at 60 fps on a laptop.

## Making it look like real e-ink

- Write a custom screen material (a `ShaderMaterial`, or `onBeforeCompile` on a standard
  material):
  - **Palette remap.** The PNG contains exactly six pure RGB values (see the contract).
    Map each one to a **realistic Spectra 6 tone** in a single lookup-table constant.
    White becomes a warm paper grey (not `#fff`), black a soft charcoal, and the colors
    noticeably muted and slightly desaturated. Use nearest-palette-color matching in the
    shader so texture filtering at the edges does not produce off-palette fringes.
  - **Paper grain.** Add very subtle static noise or a microtexture.
  - **Fully matte and non-emissive.** E-ink is reflective, with no backlight and no
    bloom. The screen is lit only by the scene lights, so it darkens naturally as the board
    turns away.
- **Refresh animation.** When a new frame arrives, play a short (about 2–3 s) stylised
  Spectra refresh: a few full-panel flashes through black, white, and the colors, an
  inverted ghost of the old image, then the new image settling in. Skip it when
  `prefers-reduced-motion` is set.

## Home page: scroll-linked reveal (the default experience)

This is the centrepiece: the board turns and reveals itself as the visitor scrolls, like
an Apple product page.

- Build the section as a tall scroll track (about 300–400vh) with a `position: sticky`,
  full-viewport canvas inside. **Scroll progress (0 to 1) drives the whole scene; no
  mouse input is needed.**
- Use framer-motion `useScroll({ target: trackRef, offset: [...] })`. Pass the progress
  into R3F through a `MotionValue` or ref read in `useFrame`, **not React state**, so
  scrolling causes no React re-renders.
- Put all choreography in one `scrollTimeline.ts`: an array of keyframes like
  `{ t, rotation: [x, y, z], position: [x, y, z], explode, cameraZ, screenOn }`.
  Interpolate between them with easing, then apply critically damped smoothing
  (`THREE.MathUtils.damp` or drei `easing.damp3`) so motion feels weighty, never jittery.
  Tuning should only mean editing data.
- Suggested beats:
  1. **Arrival.** The board emerges from darkness edge-on and rotates to face the viewer.
     The screen "wakes" with the refresh animation and the live frame appears.
  2. **The turn.** A slow, cinematic 360° rotation that reveals the PCB and ESP32 on the
     back. Partway through, a slight **exploded view**: the panel, PCB, and ESP32 separate
     along the depth axis, then reassemble.
  3. **Hero.** Settle on a three-quarter front shot showing the live frame. Headline copy
     fades in beside it (for example *"Lifeboard: my day, on paper."*) with a link to
     `/lifeboard`.
- Short text callouts tied to scroll ranges fade in and out next to the hardware, for
  example "ESP32", "13.3″ Spectra 6 e-ink", and "Redrawn every 2 minutes on AWS, for
  free".
- **Lighting:** a soft key light, a rim light that catches the board edges during the
  turn, a contact shadow under the board, and a subtle environment map. The background
  should blend with `#eeebe3`.
- After the timeline ends, visitors can grab and spin the model. On release it springs
  back to the pose defined by the scroll position.
- With `prefers-reduced-motion`, drop the choreography: show a static hero pose with a
  short fade-in.
- **Mobile:** same story with a shorter scroll track, DPR capped at 1.5, and no exploded
  view if it drops frames.

## `/lifeboard` page: free orbit

- `OrbitControls` with damping. **Disable zoom and pan**, so the page scroll is never
  hijacked. Clamp the polar angle so the board can't be flipped underneath. Allow full
  azimuth so the back is reachable.
- After a few seconds idle, ease back to a three-quarter front view with a gentle sway.
- On touch, one finger rotates and vertical page scrolling still works. Cap DPR at 2.
- Show a caption ("Updated N min ago", from `generated_at`) and a status dot: green for
  live, amber for stale, grey for offline.
- The write-up should cover the architecture (widgets → S3 → render → CloudFront → ESP32
  and this page), the public/device redaction split, and running on AWS for free. Link to
  the GitHub repos.

## Fallbacks

- **No WebGL:** show the PNG inside a flat, CSS-styled bezel.
- **Backend unreachable:** show the last frame if there is one, otherwise a tasteful
  "display offline" card.
- No failure in this feature may break the rest of the page. Wrap the canvas in an error
  boundary.

## Dev workflow

1. In `/Users/sush/Documents/Software/lifeboard-backend`, run `make install` once, then
   `make dev`. It serves frames rendered from fixture data at `http://localhost:8787`, and
   re-renders within about a second when backend render code changes. `make dev SPEED=10`
   renders every 12 s instead of every 2 min, which is handy for testing the refresh
   animation.
2. In the website repo, run `npm run dev` on port 3000. The simulator shows the local
   frame and picks up new ones on its next poll.
3. Check quickly with
   `curl -s localhost:8787/public/frame.json` (expect JSON with a `sha256`).

## Done when

- `npm run build` succeeds as a static export, with no SSR errors from three.js.
- The home teaser plays the scroll reveal smoothly at 60 fps on a laptop, both scrolling
  down and back up, and lands on the `/lifeboard` link.
- `/lifeboard` shows the live dev frame and supports free orbit.
- With the backend stopped, both pages degrade gracefully.
- Reduced-motion and mobile paths work.
- Home page Lighthouse performance doesn't noticeably regress, because three.js loads
  lazily.

## Out of scope

- Any change in `lifeboard-backend` (rendering, CORS, URLs).
- The ESP32 firmware.
