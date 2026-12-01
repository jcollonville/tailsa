"""Draw the Tailsa placeholder icon: a route trail ending in a charge bolt.

Run once: python3 scripts/make-icons.py. The PNGs are committed.
"""
from PIL import Image, ImageDraw

ACCENT = (47, 86, 198, 255)
WHITE = (255, 255, 255, 255)


def icon(size: int, maskable: bool, monochrome: bool = False) -> Image.Image:
    """`maskable`: full bleed, the glyph inside the central 60 % (Android safe zone is 80 %).
    `monochrome`: the same glyph alone, white on transparent; Android 13 themed icons
    only use its alpha channel."""
    scale = 4
    s = size * scale
    img = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    if monochrome:
        pad = s * 0.2
    elif maskable:
        d.rectangle([0, 0, s, s], fill=ACCENT)
        pad = s * 0.2
    else:
        d.rounded_rectangle([0, 0, s - 1, s - 1], radius=s * 0.22, fill=ACCENT)
        pad = s * 0.14
    inner = s - 2 * pad

    def p(x: float, y: float) -> tuple[float, float]:
        return (pad + x * inner, pad + y * inner)

    trail = [p(0.12, 0.82), p(0.30, 0.62), p(0.22, 0.42), p(0.45, 0.30), p(0.62, 0.40)]
    d.line(trail, fill=WHITE, width=int(inner * 0.08), joint="curve")
    r = inner * 0.07
    x, y = p(0.12, 0.82)
    d.ellipse([x - r, y - r, x + r, y + r], fill=WHITE)
    bolt = [p(0.78, 0.18), p(0.60, 0.52), p(0.74, 0.52), p(0.66, 0.84), p(0.90, 0.44), p(0.76, 0.44), p(0.86, 0.18)]
    d.polygon(bolt, fill=WHITE)
    return img.resize((size, size), Image.LANCZOS)


for size in (192, 512):
    icon(size, False).save(f"public/icons/icon-{size}.png")
icon(512, True).save("public/icons/maskable-512.png")
icon(512, True, monochrome=True).save("public/icons/monochrome-512.png")
icon(180, True).convert("RGB").save("public/icons/apple-touch-icon.png")
icon(32, False).save("public/icons/favicon-32.png")
