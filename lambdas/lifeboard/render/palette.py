"""Panel geometry and color set for the Pimoroni Inky Impression 13.3" (E Ink Spectra 6)."""

from __future__ import annotations

import os

from PIL import Image

PALETTE_NAME = "spectra6"

# Confirm against the panel datasheet when the display firmware is written.
DISPLAY_WIDTH = int(os.environ.get("DISPLAY_WIDTH", "1600"))
DISPLAY_HEIGHT = int(os.environ.get("DISPLAY_HEIGHT", "1200"))

# The only colors the panel can show. Frames are quantized to exactly these RGB
# values, so the device never has to dither and text stays crisp.
SPECTRA6_PALETTE: dict[str, tuple[int, int, int]] = {
    "black": (0, 0, 0),
    "white": (255, 255, 255),
    "red": (255, 0, 0),
    "yellow": (255, 255, 0),
    "green": (0, 255, 0),
    "blue": (0, 0, 255),
}


def quantize_to_palette(image: Image.Image) -> Image.Image:
    """Snap every pixel to its nearest palette color, without dithering.

    Drawing in palette colors is not enough: antialiased text produces
    in-between greys, which this step removes.
    """
    colors = list(SPECTRA6_PALETTE.values())
    # A "P" image palette has 256 slots; repeat the last color so unused slots
    # cannot introduce a seventh color.
    padded = colors + [colors[-1]] * (256 - len(colors))
    palette_image = Image.new("P", (1, 1))
    palette_image.putpalette([channel for rgb in padded for channel in rgb])
    return image.convert("RGB").quantize(palette=palette_image, dither=Image.Dither.NONE)
