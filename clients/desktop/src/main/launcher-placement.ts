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
