"""Generate the Tailsa icons from Jean's car drawing.

Sources (scripts/icons/, potrace SVG, viewBox 0 0 1024 1024):
- icon-large.svg: white car at 84 % of the width on #D7262E. Used for the web "any" icons
  (192, 512), the favicon (32), the apple-touch icon (180), the Play store icon, and the
  Android legacy launcher icon and splash image.
- icon-maskable.svg: the same car at 64 % of the width, inside the Android 66 % safe circle,
  on #D7262E. Used for the maskable icons (web manifest, Android adaptive background layer).
- Monochrome (web manifest, Android 13 themed icon): the car path of icon-maskable.svg,
  white on transparent.

Only Pillow is needed; the SVG subset used here (one filled path of M/m, L/l, C/c, Z/z in one
transformed <g>) is rasterised below, supersampled and reduced with a box filter.
The PNGs are committed: run `python3 scripts/make-icons.py` from the repository root after
changing a source.

Known and accepted: at 32 px the thin strokes of the drawing look soft.
"""
from __future__ import annotations

import re
import sys
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
SOURCES = ROOT / "scripts" / "icons"

_NUMBER = r"[-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?"
_TOKEN = re.compile(r"([MmLlCcZz])|(" + _NUMBER + r")")
_TRANSFORM = re.compile(
    r'<g transform="translate\(([-\d.]+),([-\d.]+)\) scale\(([-\d.]+),([-\d.]+)\)"'
)

Point = tuple[float, float]


def _cubic(p0: Point, p1: Point, p2: Point, p3: Point, tol: float, depth: int = 0) -> list[Point]:
    """Flattens a cubic Bézier; `tol` bounds the squared flatness (source units²)."""
    dx, dy = p3[0] - p0[0], p3[1] - p0[1]
    d1 = abs((p1[0] - p3[0]) * dy - (p1[1] - p3[1]) * dx)
    d2 = abs((p2[0] - p3[0]) * dy - (p2[1] - p3[1]) * dx)
    flat = (d1 + d2) ** 2 <= tol * (dx * dx + dy * dy)
    if depth >= 20 or (flat and (dx or dy)) or (not dx and not dy and d1 + d2 < tol):
        return [p3]
    m01 = ((p0[0] + p1[0]) / 2, (p0[1] + p1[1]) / 2)
    m12 = ((p1[0] + p2[0]) / 2, (p1[1] + p2[1]) / 2)
    m23 = ((p2[0] + p3[0]) / 2, (p2[1] + p3[1]) / 2)
    m012 = ((m01[0] + m12[0]) / 2, (m01[1] + m12[1]) / 2)
    m123 = ((m12[0] + m23[0]) / 2, (m12[1] + m23[1]) / 2)
    mid = ((m012[0] + m123[0]) / 2, (m012[1] + m123[1]) / 2)
    return _cubic(p0, m01, m012, mid, tol, depth + 1) + _cubic(mid, m123, m23, p3, tol, depth + 1)


def _parse_path(d: str, tol: float = 1e-4) -> list[list[Point]]:
    tokens = _TOKEN.findall(d)
    i = 0
    cx = cy = sx = sy = 0.0
    cmd = ""
    subpaths: list[list[Point]] = []
    current: list[Point] | None = None

    def num() -> float:
        nonlocal i
        value = float(tokens[i][1])
        i += 1
        return value

    while i < len(tokens):
        if tokens[i][0]:
            cmd = tokens[i][0]
            i += 1
            if cmd in "Zz":
                if current:
                    subpaths.append(current)
                    current = None
                cx, cy = sx, sy
                continue
        relative = cmd.islower()
        kind = cmd.upper()
        if kind == "M":
            x, y = num(), num()
            if relative:
                x, y = x + cx, y + cy
            if current:
                subpaths.append(current)
            current = [(x, y)]
            sx, sy = cx, cy = x, y
            cmd = "l" if relative else "L"  # extra coordinate pairs are implicit line-tos
        elif kind == "L":
            x, y = num(), num()
            if relative:
                x, y = x + cx, y + cy
            assert current is not None
            current.append((x, y))
            cx, cy = x, y
        elif kind == "C":
            x1, y1, x2, y2, x, y = (num() for _ in range(6))
            if relative:
                x1, y1, x2, y2, x, y = x1 + cx, y1 + cy, x2 + cx, y2 + cy, x + cx, y + cy
            assert current is not None
            current.extend(_cubic((cx, cy), (x1, y1), (x2, y2), (x, y), tol))
            cx, cy = x, y
        else:
            raise ValueError(f"unsupported path command {cmd!r}")
    if current:
        subpaths.append(current)
    return subpaths


def _rgb(color: str) -> tuple[int, int, int]:
    return (int(color[1:3], 16), int(color[3:5], 16), int(color[5:7], 16))


class Icon:
    """The car of one icon SVG, in the 1024 × 1024 icon coordinate system."""

    def __init__(self, path: Path) -> None:
        svg = path.read_text(encoding="utf-8")
        if "fill-rule" in svg or len(re.findall(r"<path\b", svg)) != 1:
            raise ValueError(f"{path}: expected a single path without fill-rule")
        transform = _TRANSFORM.search(svg)
        if transform is None:
            raise ValueError(f"{path}: missing <g transform=translate() scale()>")
        tx, ty, sx, sy = map(float, transform.groups())
        d = re.search(r'<path d="(.*?)"\s*/>', svg, re.S)
        background = re.search(r'<rect[^>]*fill="(#[0-9A-Fa-f]{6})"', svg)
        fill = re.search(r'<g[^>]*fill="(#[0-9A-Fa-f]{6})"', svg)
        if d is None or background is None or fill is None:
            raise ValueError(f"{path}: expected a background <rect>, a <g fill> and a <path>")
        self.background = _rgb(background.group(1))
        self.fill = _rgb(fill.group(1))
        self.polygons = [
            [(tx + sx * x, ty + sy * y) for x, y in subpath] for subpath in _parse_path(d.group(1))
        ]

    def mask(self, size: int) -> Image.Image:
        """Coverage (L) of the car at `size` × `size`, supersampled then box-filtered."""
        ss = max(4, min(16, -(-4096 // size)))
        big = size * ss
        k = big / 1024
        layers = [Image.new("1", (big, big), 0), Image.new("1", (big, big), 0)]
        draws = [ImageDraw.Draw(layer) for layer in layers]
        for polygon in self.polygons:
            pts = [(x * k, y * k) for x, y in polygon]
            area = sum(x0 * y1 - x1 * y0 for (x0, y0), (x1, y1) in zip(pts, pts[1:] + pts[:1]))
            draws[0 if area > 0 else 1].polygon(pts, fill=1)
        # Potrace contours: outlines and holes have opposite orientations, so the ink is where
        # exactly one of the two layers is set (even-odd rule).
        coverage = ImageChops.logical_xor(layers[0], layers[1]).convert("L")
        return coverage.resize((size, size), Image.BOX)

    def render(self, size: int, background: bool = True) -> Image.Image:
        """RGBA image: car on the background colour, or car on transparent if not `background`."""
        mask = self.mask(size)
        base = self.background + (255,) if background else self.fill + (0,)
        image = Image.new("RGBA", (size, size), base)
        image.paste(Image.new("RGBA", (size, size), self.fill + (255,)), (0, 0), mask)
        return image


def save(image: Image.Image, path: Path, rgb: bool = False) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    (image.convert("RGB") if rgb else image).save(path, optimize=True)
    print(path.relative_to(ROOT), f"{image.width}x{image.height}")


def main() -> None:
    large = Icon(SOURCES / "icon-large.svg")
    maskable = Icon(SOURCES / "icon-maskable.svg")
    if large.background != maskable.background:
        sys.exit("icon-large.svg and icon-maskable.svg have different background colours")

    web = ROOT / "public" / "icons"
    for size in (192, 512):
        save(large.render(size), web / f"icon-{size}.png")
    save(large.render(32), web / "favicon-32.png")
    save(large.render(180), web / "apple-touch-icon.png", rgb=True)
    save(maskable.render(512), web / "maskable-512.png")
    save(maskable.render(512, background=False), web / "monochrome-512.png")

    res = ROOT.parent / "app" / "android" / "app" / "src" / "main" / "res"
    for density, scale in (("mdpi", 1), ("hdpi", 1.5), ("xhdpi", 2), ("xxhdpi", 3), ("xxxhdpi", 4)):
        save(large.render(round(48 * scale)), res / f"mipmap-{density}" / "ic_launcher.png")
        save(large.render(round(300 * scale)), res / f"drawable-{density}" / "splash.png")
        save(maskable.render(round(82 * scale)), res / f"mipmap-{density}" / "ic_maskable.png")
        save(maskable.render(round(82 * scale), background=False), res / f"mipmap-{density}" / "ic_monochrome.png")
    save(large.render(512), ROOT.parent / "app" / "android" / "store_icon.png")


if __name__ == "__main__":
    main()
