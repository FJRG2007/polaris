/**
 * The colors of the window buttons drawn over a Polaris page.
 *
 * On Windows and Linux the minimize, maximize and close buttons sit on the
 * page's header (`titleBar` in windows.ts), so they have to be painted like it:
 * a dark page under light-theme buttons is a white block in the corner. Polaris
 * has its own theme setting, independent of the system's, so the colors are
 * read off the page itself - whatever is drawn under the buttons - and read
 * again whenever the theme changes.
 */

// The tree-shaken build of zod, as in `update-ready`: the page's preload reads this.
import * as z from "zod/mini";

const HEX = /^#[0-9a-f]{6}$/;

export const titleBarColorsSchema = z.object({
    background: z.string().check(z.regex(HEX)),
    symbol: z.string().check(z.regex(HEX)),
    /** Where, in page pixels, the color was read: the main process reads the
     *  drawn pixel there too. Optional, so an older page still works. */
    at: z.optional(
        z.object({
            x: z.number().check(z.gte(0), z.lte(100_000)),
            y: z.number().check(z.gte(0), z.lte(100_000))
        })
    )
});

export type TitleBarColors = z.infer<typeof titleBarColorsSchema>;

/** How tall the window buttons are at 100%: the dashboard's header, which they
 *  sit in. */
export const TITLE_BAR_HEIGHT = 48;

/** The buttons' height at a page zoom, so they keep lining up with the header
 *  the zoom scaled. They stop above its bottom border: they are drawn over the
 *  page, and over it the line would end where they begin. */
export function overlayHeight(zoom: number): number {
    const factor = Number.isFinite(zoom) && zoom > 0 ? Math.min(Math.max(zoom, 0.25), 5) : 1;
    return Math.round(TITLE_BAR_HEIGHT * factor) - Math.max(1, Math.round(factor));
}

/** The buttons' colors before a page has said what is under them, following
 *  the system's theme. */
export function defaultTitleBarColors(dark: boolean): TitleBarColors {
    return dark ? { background: "#101114", symbol: "#e6e7ea" } : { background: "#ffffff", symbol: "#1c1d21" };
}

/**
 * What a page that is not a dashboard screen - a provider's sign-in during a
 * round trip, a file on the Polaris - is given in a window whose title bar is
 * hidden: it is moved down below the buttons, and the band they
 * sit in is filled and drags the window, since that page has no header of ours.
 */
export function foreignPageCss(background: string): string {
    if (!HEX.test(background)) throw new Error("not a hex color");
    return [
        "html { padding-top: env(titlebar-area-height, 0px) !important; }",
        "html::before { content: \"\"; position: fixed; inset: 0 0 auto 0; z-index: 2147483647;",
        `  height: env(titlebar-area-height, 0px); background: ${background}; app-region: drag; }`
    ].join("\n");
}

/** The id of the way back a provider's page is given during a round trip. */
export const TRIP_BACK_ID = "polaris-desktop-trip-back";

/**
 * The script that gives a provider's page, shown during a round trip the
 * Polaris started (`navigation`), a button back to the Polaris page the trip
 * left from - without it the only way out was to quit the app. Run in an
 * isolated world, so the page's own scripts never see it; drawn in a closed
 * shadow root, so the page's styles never reach it. `inBand` puts it in the
 * band the window buttons sit in (`foreignPageCss`), else in a corner.
 */
export function tripBackScript(home: string, inBand: boolean, shortcut: string): string {
    const target = new URL(home);
    if (target.protocol !== "https:" && target.protocol !== "http:") throw new Error("not a web address");
    const place = inBand
        ? "top:0;left:8px;height:env(titlebar-area-height,40px);display:flex;align-items:center;"
        : "bottom:16px;left:16px;";
    const button = [
        "all:initial;cursor:pointer;display:inline-flex;align-items:center;gap:6px;",
        "padding:6px 12px;border-radius:8px;font:500 13px/1.2 system-ui,sans-serif;",
        "background:#1c1d21;color:#ffffff;box-shadow:0 2px 8px rgba(0,0,0,.25);app-region:no-drag;"
    ].join("");
    return [
        "(() => {",
        `  if (document.getElementById(${JSON.stringify(TRIP_BACK_ID)})) return;`,
        "  const host = document.createElement(\"div\");",
        `  host.id = ${JSON.stringify(TRIP_BACK_ID)};`,
        `  host.style.cssText = ${JSON.stringify(`all:initial;position:fixed;z-index:2147483647;app-region:no-drag;${place}`)};`,
        "  const root = host.attachShadow({ mode: \"closed\" });",
        "  const button = document.createElement(\"button\");",
        "  button.type = \"button\";",
        "  button.textContent = \"Back to Polaris\";",
        `  button.title = ${JSON.stringify(`Back to Polaris (${shortcut})`)};`,
        `  button.style.cssText = ${JSON.stringify(button)};`,
        `  button.addEventListener("click", () => window.location.assign(${JSON.stringify(target.href)}));`,
        "  root.append(button);",
        "  document.documentElement.append(host);",
        "})();"
    ].join("\n");
}

/** `rgb(16, 17, 20)` / `rgba(...)` as `#101114`, or null when it is see-through
 *  or not a color at all. */
export function hexOf(css: string): string | null {
    const match = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)(?:[\s,/]+([\d.]+%?))?\s*\)$/.exec(css.trim());
    if (!match) return null;
    const alpha = match[4];
    if (alpha !== undefined && (alpha.endsWith("%") ? parseFloat(alpha) / 100 : Number(alpha)) < 1) return null;
    const channels = [match[1], match[2], match[3]].map((value) => Math.min(255, Number(value)));
    return `#${channels.map((value) => value.toString(16).padStart(2, "0")).join("")}`;
}

/**
 * The first pixel of a captured bitmap as hex. Electron hands bitmaps over as
 * BGRA on every platform it draws the overlay on. Null for an empty capture.
 */
export function hexOfBgra(bitmap: Uint8Array): string | null {
    if (bitmap.length < 4) return null;
    const [b, g, r] = [bitmap[0]!, bitmap[1]!, bitmap[2]!];
    return `#${[r, g, b].map((value) => value.toString(16).padStart(2, "0")).join("")}`;
}

/** Light symbols on a dark ground, dark ones on a light ground. */
export function symbolFor(background: string): string {
    const [r, g, b] = [1, 3, 5].map((at) => parseInt(background.slice(at, at + 2), 16) / 255) as [number, number, number];
    const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    return luminance < 0.5 ? "#e6e7ea" : "#1c1d21";
}

/** A color's channels (0-255) and alpha (0-1). */
export interface Rgba {
    readonly r: number;
    readonly g: number;
    readonly b: number;
    readonly a: number;
}

/** A computed color - `rgb(...)`, `rgba(...)`, or the `color(srgb ...)` a
 *  newer color function computes to - or null when it is not one. */
export function rgbaOf(css: string): Rgba | null {
    const value = css.trim();
    const alphaOf = (raw: string | undefined) =>
        raw === undefined ? 1 : raw.endsWith("%") ? parseFloat(raw) / 100 : Number(raw);
    const rgb = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+%?))?\s*\)$/.exec(value);
    const srgb = /^color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+%?))?\s*\)$/.exec(value);
    const match = rgb ?? srgb;
    if (!match) return null;
    const scale = rgb ? 1 : 255;
    const [r, g, b] = [match[1], match[2], match[3]].map((channel) => Math.min(255, Number(channel) * scale)) as [
        number,
        number,
        number
    ];
    const a = Math.min(1, Math.max(0, alphaOf(match[4])));
    return [r, g, b, a].every(Number.isFinite) ? { r, g, b, a } : null;
}

/**
 * What shows through a stack of layers, top first: each one's color over
 * everything under it. Null when nothing in the stack is opaque enough to say.
 *
 * The buttons are one flat color, so they have to be what the eye sees there,
 * not the first opaque thing under them: with a dialog open the page under the
 * buttons is dimmed by its backdrop, and reading past the backdrop to the page
 * painted the buttons the undimmed color - a light block in the corner of a
 * dark screen.
 */
export function composite(layers: readonly Rgba[]): string | null {
    let left = 1;
    const sum = { r: 0, g: 0, b: 0 };
    for (const layer of layers) {
        if (layer.a <= 0) continue;
        sum.r += layer.r * layer.a * left;
        sum.g += layer.g * layer.a * left;
        sum.b += layer.b * layer.a * left;
        left *= 1 - layer.a;
        if (left < 0.004) break;
    }
    if (left >= 0.004) return null;
    const hex = (value: number) => Math.round(Math.min(255, Math.max(0, value))).toString(16).padStart(2, "0");
    return `#${hex(sum.r)}${hex(sum.g)}${hex(sum.b)}`;
}

/** The page's own ground: the root's, else the body's, else the dark default. */
function pageGround(): string {
    for (const node of [document.documentElement, document.body]) {
        const colour = node ? rgbaOf(getComputedStyle(node).backgroundColor) : null;
        if (colour && colour.a > 0) return composite([{ ...colour, a: 1 }])!;
    }
    return defaultTitleBarColors(true).background;
}

/** The color the eye sees at a point: every layer drawn there, top first,
 *  with its own opacity and its ancestors' folded in. */
function backgroundAt(x: number, y: number): string | null {
    const layers: Rgba[] = [];
    for (const node of document.elementsFromPoint(x, y)) {
        const colour = rgbaOf(getComputedStyle(node).backgroundColor);
        if (!colour || colour.a === 0) continue;
        let opacity = 1;
        for (let up: Element | null = node; up; up = up.parentElement) opacity *= Number(getComputedStyle(up).opacity) || 0;
        layers.push({ ...colour, a: colour.a * opacity });
    }
    return composite(layers);
}

/**
 * Report the colors under the buttons now and whenever the page's theme or its
 * content changes. Runs in a page's preload; `report` is only called with a
 * change, so a page that redraws often does not send a message per frame.
 */
export function followTitleBarColors(report: (colors: TitleBarColors) => void): void {
    // The zoom is part of it: the main process sizes the buttons by it, and a
    // zoom changes the device pixel ratio and fires a resize.
    let last = "";
    let queued = false;
    const read = () => {
        queued = false;
        // Just left of where the buttons are: what they are drawn over.
        const overlay = (navigator as Navigator & { windowControlsOverlay?: { getTitlebarAreaRect(): DOMRect; }; })
            .windowControlsOverlay;
        const area = overlay?.getTitlebarAreaRect();
        const x = area && area.width > 0 ? Math.max(0, area.x + area.width - 2) : window.innerWidth - 160;
        // A gradient, an image or a theme's artwork has no background color to
        // read, so the page's own ground stands in and the main process reads
        // the pixel actually drawn there (`at`).
        const background = backgroundAt(x, 8) ?? pageGround();
        const key = `${background}@${window.devicePixelRatio}@${Math.round(x)}`;
        if (key === last) return;
        last = key;
        report({ background, symbol: symbolFor(background), at: { x, y: 8 } });
    };
    const soon = () => {
        if (queued) return;
        queued = true;
        requestAnimationFrame(read);
    };
    window.addEventListener("DOMContentLoaded", () => {
        soon();
        // A theme is a class or a style on the root; a new screen can bring a
        // different header.
        new MutationObserver(soon).observe(document.documentElement, {
            attributes: true,
            attributeFilter: ["class", "style", "data-theme"]
        });
        // A panel, a menu or a full-window viewer is often put inside a
        // portal rather than straight on the body, and opens without a
        // transition: anything added or opened anywhere is a reason to look.
        new MutationObserver(soon).observe(document.body, {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: ["data-state", "open", "class", "style"]
        });
    });
    window.addEventListener("load", soon);
    // A dialog's backdrop fades in: read again once it has, or the buttons keep
    // the color of its first frame.
    document.addEventListener("transitionend", soon, true);
    document.addEventListener("animationend", soon, true);
    window.addEventListener("resize", soon);
}
