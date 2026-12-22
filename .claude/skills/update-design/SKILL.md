---
name: update-design
description: Change what the Lifeboard dashboard frame draws, end to end - update the Figma design file, the renderer's Satori template to match, the tests and any cross-repo contract, then render mockups and open them for review. Use for any visual change to a panel, the header or footer, tokens, themes, or a new on-screen element.
---

# Update the dashboard design

The frame's design lives in two places that must stay in step: the Figma file and the renderer template
(`renderer/src/template/`). A design change is done only when both match, the tests pass, and the user has seen
mockups.

Figma file: "Surf Dashboard — Inky Impression 13.3"
https://www.figma.com/design/ZbftSFnw89zTDSUfwsRvL0/Surf-Dashboard-%E2%80%94-Inky-Impression-13.3?node-id=0-1
(file key `ZbftSFnw89zTDSUfwsRvL0`). The main dashboard frame is node `2:36`; each template file's header comment
names the Figma node it implements (e.g. Header `2:37`, Pill component set `2:35`).

## 1. Understand the change against the current design

- Read the Figma frame first (Figma MCP: metadata / design context / screenshot of the relevant node) and the
  template file that implements it. Note exact boxes, inks, text styles and auto-layout.
- Constraints every design must respect:
  - Six inks only (`INK` in `renderer/src/template/tokens.ts`); structural colors go through the theme `Palette`
    (`pal.paper` / `pal.black` / `textOn`) so night, cyanotype and coded-header themes keep working.
  - Text uses the named styles (`TS`, `Text s="…"`); layout boxes come from `renderer/assets/tokens.json`.
  - Frame content must change only when payload data does: no render-clock text.
  - Anything personal shown on screen needs a `PUBLIC_REDACTORS` entry in `renderer/src/lambda/redaction.ts`.
  - Anything the device or website must draw into, or read from fixed pixels, is part of
    `docs/display-contract.md`: give it fixed geometry that does not depend on text widths, document it, and tell
    the user the firmware/website must change.
- If the request is ambiguous about placement or size, pick a sensible option consistent with nearby elements and
  say what you chose.

## 2. Update Figma

Use the Figma MCP server's write tools to make the same change in the file, on the matching node, using the file's
existing variables (inks), text styles and components rather than raw values. Keep auto-layout so the Figma
numbers stay the source for the template. Afterwards take a screenshot of the edited node to confirm.

If no Figma MCP server with write access is connected (no `mcp__figma*` tools, or writes fail), do not skip this
silently. Finish the other steps, then give the user an exact change list for Figma (node, position and size,
inks, text style, auto-layout order) and how to connect the server:
`claude mcp add --transport http figma https://mcp.figma.com/mcp`, then `/mcp` to authenticate.

## 3. Update the template

- Edit the panel/component under `renderer/src/template/` and, for new boxes or rules, `assets/tokens.json`.
  Keep each file's header comment accurate: what it draws and which Figma node it implements.
- Put fixed geometry and pure logic in plain TS modules (testable without rendering); keep JSX thin.
- If the render payload shape changes, update `renderer/contract/render-payload.schema.json`,
  `src/contract/payload.ts`, `src/adapt/`, and `contract/sample-payload.json` together.

## 4. Test

- Add or update tests next to the code (`renderer/test/template/…`): exact-pixel checks for new elements across
  `THEME_IDS`, and unit tests for pure helpers.
- Run `make test`. The golden tests compare against Figma exports in `renderer/test/golden/`. If the design
  intentionally moved pixels:
  - preferably export the updated frame from Figma at 1× and replace the golden PNG, or
  - mask the changed region in `renderer/test/template/goldenHarness.ts` (`MASKS`) with a comment saying why, and
    tell the user the golden needs refreshing.
  Never loosen `LIMITS` to make a diff pass.

## 5. Mockups

```sh
make mockups                                   # default themes, sample battery levels
make mockups ARGS="--themes main,c8-night-mode --battery 50"
```

This writes upright 1600×1200 PNGs in simulated panel colors to `renderer/out/mockups/`, plus a 4× crop of the
header status corner per theme. Look at them yourself (Read the PNGs) and fix anything off before showing the user.
Pick themes that exercise the change (`THEME_IDS` in `renderer/src/contract/variants.ts`; at minimum `main`,
`c8-night-mode`, and one art theme such as `v4-model-run`). If the change is outside the header, extend the crop in
`renderer/scripts/mockups.ts` or view the full frames.

Then open them for the user: `open renderer/out/mockups/*.png`.

## 6. Report

Tell the user: what changed in Figma (or the manual change list if it could not be written), the template files
touched, test results, the mockup paths, and any contract changes the firmware (`lifeboard-display`) or website
(`soohyunchoi.com-2.0`) must pick up.
