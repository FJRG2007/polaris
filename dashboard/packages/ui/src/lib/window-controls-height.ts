/**
 * The height of the band the desktop app's window buttons take, in px - the
 * `--window-controls-height` the page's CSS reads, for code that positions in
 * numbers. 0 in a browser and while the app's overlay is off.
 *
 * The buttons are drawn over the page, above any z-index, so anything placed by
 * hand against the window's top (a tooltip, a hint, a picker) takes this as
 * the top of the window instead of 0. No imports: the extension's bundle takes
 * it along with the title tooltips.
 */

type WindowControlsOverlay = { visible: boolean; getTitlebarAreaRect(): { height: number; }; };

export function windowControlsHeight(): number {
    if (typeof navigator === "undefined") return 0;
    const overlay = (navigator as { windowControlsOverlay?: WindowControlsOverlay; }).windowControlsOverlay;
    return overlay?.visible ? Math.max(0, overlay.getTitlebarAreaRect().height) : 0;
}
