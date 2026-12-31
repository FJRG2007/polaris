/**
 * Where the launcher window goes when it is shown, worked out from the display
 * under the pointer at that moment and nothing remembered from an earlier show.
 * The window is only as big as the panel and its results need - never the whole
 * work area - and the panel is pinned to its top, at a fixed offset from its
 * left edge (`LAUNCHER_PANEL_CSS`). So the panel's place follows from the
 * window's corner alone: a window Windows sized by another display's scale
 * factor (electron/electron#10862) does not move it.
 *
 * Every rectangle is in Electron's screen coordinates (DIPs), the space
 * `screen` answers in on every platform, so a display above or left of the
 * primary one has negative coordinates and a display with a different scale
 * factor needs no conversion here. Pure, so it can be asserted without a screen.
 */

/** The window's width in the page's CSS pixels: the widest panel (48rem, with its detail pane) plus a margin. */
export const PANEL_WINDOW_WIDTH = 800;
/** Room for the field, the longest list and the hints. */
export const PANEL_WINDOW_HEIGHT = 720;

/** The panel every search is drawn in, wherever it comes from. */
const PANEL = `[role="dialog"]:has([data-search-list])`;

/**
 * The launcher's own proportions (see `docs/comet-switchblade-parity.md`): one
 * fixed box with the footer always in the same place, a tall field, one-line
 * rows with their context at the right, and inset rounded highlights. Sizes
 * only; every color stays the dashboard's theme. A page from a host before the
 * `data-search-*` marks keeps its own look.
 */
const PANEL_DESIGN = `    ${PANEL} {
        display: flex !important;
        flex-direction: column;
        max-width: 750px !important;
        height: 460px !important;
        border-radius: 22px !important;
    }
    ${PANEL} [data-search-field] { flex: none; min-height: 56px; padding-inline: 19px; }
    ${PANEL} [data-search-field] input { height: 56px; font-size: 18.5px; }
    ${PANEL} [data-search-body] { flex: 1 1 0; min-height: 0; }
    ${PANEL} [data-search-list] { flex: 1 1 0; min-height: 0; max-height: none !important; padding: 8px 12px; }
    ${PANEL} [data-search-aside] { max-height: none !important; }
    ${PANEL} [data-search-option] { min-height: 36px; padding: 0 7px; gap: 10px; border-radius: 12px; }
    ${PANEL} [data-search-option] > :is(svg, img):first-child { width: 22px; height: 22px; border-radius: 5px; }
    ${PANEL} [data-search-text] { display: flex; align-items: baseline; gap: 12px; }
    ${PANEL} [data-search-text] > :first-child { min-width: 0; flex: 0 1 auto; }
    ${PANEL} [data-search-text] > :nth-child(2) { min-width: 0; flex: 0 1 auto; margin-inline-start: auto; }
    ${PANEL} [data-search-footer] { flex: none; min-height: 44px; margin-top: auto; padding-inline: 19px; }`;

/**
 * Put into the page (`insertCSS`, so the instance's own `/launcher` page gets it
 * whatever its version). The panel appears at once, with no entrance animation:
 * the key was pressed to type. The panel is centered in the window both ways - the
 * window itself is centered on the work area, so the panel is in the middle of
 * the screen - and held a fixed distance from the left, so a window of the
 * wrong width cannot carry it off center. Under 640px the page draws its phone
 * layout, which fills the window as it is.
 */
export const LAUNCHER_PANEL_CSS = `[data-search-backdrop], [data-search-backdrop] + [role="dialog"] {
    animation: none !important;
    transition: none !important;
}
@media (min-width: 640px) {
    [data-search-backdrop] + [role="dialog"], [role="dialog"].fixed {
        left: min(50vw, ${PANEL_WINDOW_WIDTH / 2}px) !important;
        top: 50% !important;
        --tw-translate-y: -50% !important;
        max-height: calc(100vh - 32px) !important;
    }
${PANEL_DESIGN}
}`;

export interface Rect {
    x: number;
    y: number;
    width: number;
    height: number;
}

/** The part of an Electron `Display` the placement reads. */
export interface PlacementDisplay {
    bounds: Rect;
    workArea: Rect;
}

function usable(rect: Rect): boolean {
    return [rect.x, rect.y, rect.width, rect.height].every(Number.isFinite) && rect.width > 0 && rect.height > 0;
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
 * The launcher window's bounds on `display`: the panel's size (times the page's
 * zoom), centered on the work area both ways, shrunk only where it would not
 * fit. A work area a window
 * manager reports empty falls back to the display's bounds.
 */
export function launcherBounds(display: PlacementDisplay, zoom: number): Rect {
    const area = fitWithin(usable(display.workArea) ? display.workArea : display.bounds, display.bounds);
    const scale = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
    const width = Math.floor(Math.min(PANEL_WINDOW_WIDTH * scale, area.width));
    const height = Math.floor(Math.min(PANEL_WINDOW_HEIGHT * scale, area.height));
    return fitWithin({ x: area.x + (area.width - width) / 2, y: area.y + (area.height - height) / 2, width, height }, area);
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
