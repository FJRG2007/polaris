/**
 * Where the launcher window goes when it is shown, worked out from the
 * displays as they are at that moment and nothing remembered from an earlier
 * show. Every rectangle is in Electron's screen coordinates (DIPs), the space
 * `screen` answers in on every platform, so a display above or left of the
 * primary one has negative coordinates and a display with a different scale
 * factor needs no conversion here. Pure, so it can be asserted without a screen.
 */

export interface Rect {
    x: number;
    y: number;
    width: number;
    height: number;
}

export interface Point {
    x: number;
    y: number;
}

/** The part of an Electron `Display` the placement reads. */
export interface PlacementDisplay {
    id: number;
    bounds: Rect;
    workArea: Rect;
}

export interface PlacementInput {
    /** Every display attached now (`screen.getAllDisplays()`). */
    displays: readonly PlacementDisplay[];
    /** The pointer (`screen.getCursorScreenPoint()`). */
    cursor: Point;
    /** The bounds of the focused Polaris window, if any, for when the pointer is on no display. */
    focused: Rect | null;
    /** The primary display's id (`screen.getPrimaryDisplay().id`). */
    primaryId: number | null;
}

function contains(rect: Rect, point: Point): boolean {
    return point.x >= rect.x && point.x < rect.x + rect.width && point.y >= rect.y && point.y < rect.y + rect.height;
}

function usable(rect: Rect): boolean {
    return [rect.x, rect.y, rect.width, rect.height].every(Number.isFinite) && rect.width > 0 && rect.height > 0;
}

/**
 * The display the launcher opens on: the one under the pointer; when the
 * pointer is on none (it was on a display just unplugged), the one holding the
 * middle of the focused window; then the primary one; then any. Null only with
 * no display at all.
 */
export function launcherDisplay(input: PlacementInput): PlacementDisplay | null {
    const displays = input.displays.filter((display) => usable(display.bounds));
    const under = (point: Point) => displays.find((display) => contains(display.bounds, point));
    const focused = input.focused && usable(input.focused) ? { x: input.focused.x + input.focused.width / 2, y: input.focused.y + input.focused.height / 2 } : null;
    return under(input.cursor) ?? (focused ? under(focused) : undefined) ?? displays.find((display) => display.id === input.primaryId) ?? displays[0] ?? null;
}

/**
 * A rectangle moved and, if it has to, shrunk so all of it lies inside `area`:
 * never larger than the area, never hanging off any of its edges. Whole pixels,
 * since each platform rounds a fractional size its own way; sizes round down so
 * a fractional work area never reaches into the taskbar.
 */
export function fitWithin(rect: Rect, area: Rect): Rect {
    const width = Math.max(1, Math.min(Math.floor(rect.width), Math.floor(area.width)));
    const height = Math.max(1, Math.min(Math.floor(rect.height), Math.floor(area.height)));
    const left = Math.ceil(area.x);
    const top = Math.ceil(area.y);
    const x = Math.min(Math.max(Math.round(rect.x), left), left + Math.floor(area.width) - width);
    const y = Math.min(Math.max(Math.round(rect.y), top), top + Math.floor(area.height) - height);
    return { x, y, width, height };
}

/**
 * The launcher window's bounds: the whole work area of `launcherDisplay` (the
 * page centers its panel in it), kept inside that display. A work area a
 * window manager reports empty falls back to the display's bounds.
 */
export function launcherBounds(input: PlacementInput): Rect | null {
    const display = launcherDisplay(input);
    if (!display) return null;
    return fitWithin(usable(display.workArea) ? display.workArea : display.bounds, display.bounds);
}

/** Whether a window's actual bounds are the ones asked for, give or take the pixel a scale factor rounds away. */
export function samePlace(actual: Rect, wanted: Rect): boolean {
    return Math.abs(actual.x - wanted.x) <= 1 && Math.abs(actual.y - wanted.y) <= 1 && Math.abs(actual.width - wanted.width) <= 1 && Math.abs(actual.height - wanted.height) <= 1;
}

/** The page's own size inside the window (`innerWidth`, `innerHeight`), in CSS pixels. */
export interface Viewport {
    width: number;
    height: number;
}

/**
 * Whether the page inside the window is another size than the bounds the
 * window was given, once the page's zoom is undone. `getBounds` can report the
 * asked bounds while Windows drew the window by another display's scale factor
 * (electron/electron#10862), and the page then centers its panel in a window
 * larger than the screen - off to the right and down. The page's own size is
 * what it actually got. Two pixels of slack for rounding.
 */
export function viewportOff(viewport: Viewport, wanted: Rect, zoom: number): boolean {
    const scale = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
    return Math.abs(viewport.width * scale - wanted.width) > 2 || Math.abs(viewport.height * scale - wanted.height) > 2;
}

/** Most one show may correct its window, so a page that never agrees cannot loop. */
export const MAX_RESEATS = 6;

/** Bounds a correction may ask for, as a multiple of the wanted size: past it the report is nonsense, not a scale factor. */
const MAX_SCALE = 4;

/**
 * The bounds to ask for on the next correction, `attempt` counting from 0.
 * The first retry asks for the wanted bounds again (from a small hop, see
 * `reseat`). When that came out the same wrong size, Windows is applying
 * another scale factor to what it is asked: the next ask is the size that,
 * scaled the way the window was just scaled, comes out as the wanted one. The
 * ask is relative to the last one asked, so a report that arrives late only
 * moves it a step and the next report corrects it again. The corner stays at
 * the wanted one.
 */
export function nextAsk(asked: Rect, wanted: Rect, viewport: Viewport, zoom: number, attempt: number): Rect {
    if (attempt < 1) return wanted;
    const scale = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
    const factor = (got: number, want: number) => {
        const ratio = got > 0 ? want / got : 1;
        return Number.isFinite(ratio) ? Math.min(Math.max(ratio, 1 / MAX_SCALE), MAX_SCALE) : 1;
    };
    const width = Math.max(1, Math.round(asked.width * factor(viewport.width * scale, wanted.width)));
    const height = Math.max(1, Math.round(asked.height * factor(viewport.height * scale, wanted.height)));
    return { x: wanted.x, y: wanted.y, width, height };
}
