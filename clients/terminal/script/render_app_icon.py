"""Polaris Terminal app icon: dark tile, purple edge, white prompt, Polaris star.

Its own icon so it is told apart from Polaris Desktop in the taskbar, search
and docks. Renders every file that carries it (needs Pillow):

    python script/render_app_icon.py

The macOS icon bundle gets the glyph alone: its tile is the fill in icon.json,
which has to match TILE, and macOS cuts the shape. The installer banner keeps
its wordmark; only the tile on it is redrawn.
"""

from pathlib import Path
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
CHANNELS = ("oss", "stable")
DOCK_ICON = ROOT / "app/DockTilePlugin/Resources/pterm_2.png"
MAC_GLYPH = ROOT / "app/channels/stable/icon/AppIcon.icon/Assets/Glyph.svg"
INSTALLER_IMAGES = ROOT / "script/windows/installer-images"

S = 1024
TILE = (23, 20, 31, 255)
EDGE = (118, 50, 236, 255)
STAR = (159, 107, 255, 255)
INK = (255, 255, 255, 255)

SMALL_IMAGE = 58
SMALL_MARK = 42

PROMPT = ((250, 360), (478, 540), (250, 720))
PROMPT_WIDTH = 104
CURSOR = (540, 672, 790, 772)
CURSOR_RADIUS = 50
STAR_AT = (742, 300, 330)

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

    def p(x, y):
        return (cx + (x - 16) * k, cy + (y - 16) * k)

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
    w = PROMPT_WIDTH * scale
    chevron = [(x * scale, y * scale) for x, y in PROMPT]
    d.line(chevron, fill=INK, width=w, joint="curve")
    for x, y in (chevron[0], chevron[2]):
        d.ellipse((x - w / 2, y - w / 2, x + w / 2, y + w / 2), fill=INK)
    d.rounded_rectangle([v * scale for v in CURSOR], radius=CURSOR_RADIUS * scale, fill=INK)
    d.polygon(star(*(v * scale for v in STAR_AT)), fill=STAR)
    return im.resize((S, S), Image.LANCZOS)

def css(color):
    return "#%02x%02x%02x" % color[:3]

def glyph_svg():
    def points(pts):
        return " ".join(f"{x:.2f},{y:.2f}" for x, y in pts)

    x0, y0, x1, y1 = CURSOR
    return "\n".join((
        f'<svg width="{S}" height="{S}" viewBox="0 0 {S} {S}" fill="none" xmlns="http://www.w3.org/2000/svg">',
        f'<polyline points="{points(PROMPT)}" stroke="{css(INK)}" stroke-width="{PROMPT_WIDTH}" stroke-linecap="round" stroke-linejoin="round"/>',
        f'<rect x="{x0}" y="{y0}" width="{x1 - x0}" height="{y1 - y0}" rx="{CURSOR_RADIUS}" fill="{css(INK)}"/>',
        f'<polygon points="{points(star(*STAR_AT))}" fill="{css(STAR)}"/>',
        "</svg>",
        "",
    ))

def place(canvas, icon, size, at):
    tile = icon.resize((size, size), Image.LANCZOS)
    canvas.paste(tile, at, tile)
    return canvas

def render_channel(icon, out):
    for size in (16, 32, 48, 64, 128, 256, 512):
        icon.resize((size, size), Image.LANCZOS).save(out / f"{size}x{size}.png")
    icon.save(out / "icon.ico", sizes=[(16, 16), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])

def render_installer_images(icon):
    logo = INSTALLER_IMAGES / "polaris-terminal-logo.bmp"
    # The wizard draws this flush against the window's top and right edges, so
    # the margin around the mark has to be in the image.
    margin = (SMALL_IMAGE - SMALL_MARK) // 2
    canvas = Image.new("RGB", (SMALL_IMAGE, SMALL_IMAGE), "white")
    place(canvas, icon, SMALL_MARK, (margin, margin)).save(logo, dpi=(96, 96))
    path = INSTALLER_IMAGES / "polaris-terminal-banner.bmp"
    with Image.open(path) as source:
        banner = source.convert("RGB")
    banner.paste(EDGE[:3], (43, 92, 159, 208))
    place(banner, icon, 116, (43, 92)).save(path, dpi=(96, 96))

def main() -> None:
    icon = draw()
    for channel in CHANNELS:
        render_channel(icon, ROOT / "app/channels" / channel / "icon/no-padding")
    place(Image.new("RGBA", (S, S), (0, 0, 0, 0)), icon, 792, (116, 116)).save(DOCK_ICON)
    MAC_GLYPH.parent.mkdir(exist_ok=True)
    MAC_GLYPH.write_text(glyph_svg(), encoding="utf-8", newline="\n")
    render_installer_images(icon)

if __name__ == "__main__":
    main()
