/**
 * The band at the top of the window the desktop app's title bar takes, for
 * code that places a popup in numbers. Kept free of imports so the vendored
 * editors (`@polaris/ui/title-bar`) can read it without the design system.
 */

type WindowControlsOverlay = { visible: boolean; getTitlebarAreaRect(): { height: number } };

/** The height of the band the desktop app's window buttons take, in px - the
 *  `--window-controls-height` the page's CSS reads, for code that positions in
 *  numbers. 0 in a browser and while the app's overlay is off. */
export function windowControlsHeight(): number {
    if (typeof navigator === "undefined") return 0;
    const overlay = (navigator as { windowControlsOverlay?: WindowControlsOverlay })
        .windowControlsOverlay;
    return overlay?.visible ? Math.max(0, overlay.getTitlebarAreaRect().height) : 0;
}

/**
 * The highest a popup may start, in px from the top of the window: `margin`
 * below the title bar's band (`topInset`, read from the window when not given;
 * 0 in a browser). Room above an anchor is its top minus this, so a popup that
 * would reach into the band opens below instead.
 */
export function popupCeiling(margin: number, topInset: number = windowControlsHeight()): number {
    return margin + Math.max(0, topInset);
}
