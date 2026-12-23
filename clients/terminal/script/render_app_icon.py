"""Polaris Terminal app icon: dark tile, purple edge, white prompt, Polaris star.

Its own icon so it is told apart from Polaris Desktop in the taskbar, search
and docks. Renders the PNGs and the ICO of a channel:

    python script/render_app_icon.py app/channels/oss/icon/no-padding
"""

import sys
from pathlib import Path
from PIL import Image, ImageDraw

S = 1024
TILE = (23, 20, 31, 255)
EDGE = (118, 50, 236, 255)
STAR = (159, 107, 255, 255)
INK = (255, 255, 255, 255)

def quad(p0, p1, p2, steps=48):
    out = []
    for i in range(steps + 1):
        t = i / steps
        x = (1 - t) ** 2 * p0[0] + 2 * (1 - t) * t * p1[0] + t * t * p2[0]
        y = (1 - t) ** 2 * p0[1] + 2 * (1 - t) * t * p1[1] + t * t * p2[1]
        out.append((x, y))
    return out

def star(cx, cy, size):
    # The mark's geometry from clients/desktop/src/renderer/mark.svg, on a 32 grid.
    k = size / 26.0
    p = lambda x, y: (cx + (x - 16) * k, cy + (y - 16) * k)
    pts = []
    pts += quad(p(16, 3), p(17.6, 12.6), p(29, 16))
    pts += quad(p(29, 16), p(17.6, 19.4), p(16, 29))
    pts += quad(p(16, 29), p(14.4, 19.4), p(3, 16))
    pts += quad(p(3, 16), p(14.4, 12.6), p(16, 3))
    return pts

def draw(scale=4):
    n = S * scale
    im = Image.new("RGBA", (n, n), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    r = 224 * scale
    d.rounded_rectangle((0, 0, n - 1, n - 1), radius=r, fill=EDGE)
    e = 40 * scale
    d.rounded_rectangle((e, e, n - 1 - e, n - 1 - e), radius=r - e, fill=TILE)
    w = 104 * scale
    chevron = [(250 * scale, 360 * scale), (478 * scale, 540 * scale), (250 * scale, 720 * scale)]
    d.line(chevron, fill=INK, width=w, joint="curve")
    for x, y in (chevron[0], chevron[2]):
        d.ellipse((x - w / 2, y - w / 2, x + w / 2, y + w / 2), fill=INK)
    d.rounded_rectangle((540 * scale, 672 * scale, 790 * scale, 772 * scale), radius=50 * scale, fill=INK)
    d.polygon(star(742 * scale, 300 * scale, 330 * scale), fill=STAR)
    return im.resize((S, S), Image.LANCZOS)

def main(out_dir: str) -> None:
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    big = draw()
    for size in (16, 32, 48, 64, 128, 256, 512):
        big.resize((size, size), Image.LANCZOS).save(out / f"{size}x{size}.png")
    big.save(out / "icon.ico", sizes=[(16, 16), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])

if __name__ == "__main__":
    main(sys.argv[1])
