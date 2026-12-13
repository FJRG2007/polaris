/**
 * Where the emoji picker's panel opens, given its button.
 */

import { popupCeiling } from "@polaris/ui";

/** The panel's width, the tallest it grows to on a roomy window, and the least
 *  height worth opening upward into. */
export const PANEL_WIDTH = 320;
const MOST_HEIGHT = 400;
const LEAST_HEIGHT = 220;

/** How far the panel keeps off the edge of the window and off its button. */
const EDGE_GAP = 8;

/** Where the panel goes. */
export interface Placement {
    readonly left: number;
    /** One edge is pinned and the other is left free, so the panel does not have
     *  to be measured to be placed: opening upward pins the bottom to the top of
     *  the button, which is right whatever height the panel turns out to be. */
    readonly top?: number;
    readonly bottom?: number;
    readonly maxHeight: number;
}

/**
 * Above its button if there is room for a usable panel there, below if there is
 * not, and never past either side of the window.
 *
 * The composer is at the bottom of the screen, so above is almost always the
 * answer; below is what happens on a short window, and it is better than a panel
 * that runs off the top with its search field out of reach. The desktop app's
 * title bar (`topInset`, 0 in a browser) is not room above.
 */
export function placeEmojiPanel(
    button: { left: number; top: number; bottom: number },
    viewport: { width: number; height: number },
    topInset = 0
): Placement {
    const left = Math.max(EDGE_GAP, Math.min(button.left, viewport.width - PANEL_WIDTH - EDGE_GAP));
    const roomAbove = button.top - popupCeiling(EDGE_GAP * 2, topInset);
    const roomBelow = viewport.height - button.bottom - EDGE_GAP * 2;
    if (roomAbove >= LEAST_HEIGHT || roomAbove >= roomBelow) {
        return {
            left,
            bottom: viewport.height - button.top + EDGE_GAP,
            maxHeight: Math.min(roomAbove, MOST_HEIGHT)
        };
    }
    return { left, top: button.bottom + EDGE_GAP, maxHeight: Math.min(roomBelow, MOST_HEIGHT) };
}
