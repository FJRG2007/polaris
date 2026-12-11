/**
 * Where the drawing overlay goes for what is being shared: over a whole
 * display, or over one window and wherever that window moves.
 *
 * Pure, so the placement can be checked against fixtures without Electron or a
 * real window. `main/annotate-overlay` feeds it the displays and what the
 * window tracker (`main/window-track`) reads.
 */

export interface Rect {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
}

export interface DisplayLike {
    readonly id: number;
    /** In device-independent pixels, the unit a BrowserWindow is placed in. */
    readonly bounds: Rect;
}

/** A `desktopCapturer` source id read apart: `screen:1:0`, `window:132456:0`. */
export type ShareTarget =
    | { readonly kind: "screen"; readonly displayId: string; }
    /** `handle` is the native window handle: an HWND on Windows. */
    | { readonly kind: "window"; readonly handle: number; };

const SOURCE = /^(screen|window):(\d+):\d+$/;

/** What a source id points at. Null for anything not shaped like one. */
export function shareTarget(id: string, displayId: string): ShareTarget | null {
    const match = SOURCE.exec(id);
    if (!match) return null;
    if (match[1] === "screen") return { kind: "screen", displayId };
    const handle = Number(match[2]);
    return Number.isSafeInteger(handle) && handle > 0 ? { kind: "window", handle } : null;
}

/**
 * The display a screen share is of. Some systems leave the display id empty on
 * a screen source; with one display there is no question which it is.
 */
export function displayFor<T extends DisplayLike>(displays: readonly T[], displayId: string): T | null {
    const named = displays.find((display) => String(display.id) === displayId);
    return named ?? (displays.length === 1 ? (displays[0] ?? null) : null);
}

/** One reading of the shared window. */
export type WindowState =
    | { readonly state: "shown"; readonly rect: Rect; }
    /** Minimized, hidden, or on another virtual desktop: nothing to draw over. */
    | { readonly state: "hidden"; }
    /** Closed: the drawing over it ends. */
    | { readonly state: "gone"; };

/**
 * One line from the tracker: `s <left> <top> <right> <bottom>` in physical
 * pixels for a window on screen, `h` for one that is not, `g` for one that no
 * longer exists. Anything else is null and ignored.
 */
export function parseTrackLine(line: string): WindowState | null {
    const text = line.trim();
    if (text === "h") return { state: "hidden" };
    if (text === "g") return { state: "gone" };
    const match = /^s (-?\d{1,6}) (-?\d{1,6}) (-?\d{1,6}) (-?\d{1,6})$/.exec(text);
    if (!match) return null;
    const [left, top, right, bottom] = match.slice(1).map(Number) as [number, number, number, number];
    if (right <= left || bottom <= top) return { state: "hidden" };
    return { state: "shown", rect: { x: left, y: top, width: right - left, height: bottom - top } };
}

/**
 * The overlay's place over a window, in device-independent pixels.
 *
 * The tracker reads the window's visible frame in physical pixels (the DWM
 * extended frame bounds, which leave out the invisible resize border and the
 * shadow - the same frame a window capture crops to). `toDip` is the system's
 * own conversion (`screen.screenToDipRect`), which knows each display's scale;
 * the result is rounded inward so the overlay never spills past the window.
 * Null when what is left is too small to draw on.
 */
export function windowOverlayBounds(physical: Rect, toDip: (rect: Rect) => Rect): Rect | null {
    const dip = toDip(physical);
    const x = Math.ceil(dip.x);
    const y = Math.ceil(dip.y);
    const width = Math.floor(dip.x + dip.width) - x;
    const height = Math.floor(dip.y + dip.height) - y;
    if (!(width >= 8 && height >= 8)) return null;
    return { x, y, width, height };
}

