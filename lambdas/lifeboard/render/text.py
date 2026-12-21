"""Font loading and text fitting shared by the frame layout and widget panels."""

from __future__ import annotations

from functools import lru_cache

from PIL import ImageDraw, ImageFont

Font = ImageFont.FreeTypeFont | ImageFont.ImageFont

ELLIPSIS = "…"


@lru_cache(maxsize=32)
def font(size: int) -> Font:
    """Pillow's bundled scalable font at ``size`` px, so the Lambda needs no font files.

    Cached because loading parses the font file, and a frame asks for the same few
    sizes many times.
    """
    return ImageFont.load_default(size=size)


def fit_text(draw: ImageDraw.ImageDraw, text: str, text_font: Font, max_width: float) -> str:
    """Truncate ``text`` with an ellipsis so it renders no wider than ``max_width``."""
    if draw.textlength(text, font=text_font) <= max_width:
        return text
    while text and draw.textlength(text + ELLIPSIS, font=text_font) > max_width:
        text = text[:-1]
    return text.rstrip() + ELLIPSIS
