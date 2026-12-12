/**
 * Whether the window is composited without the graphics card, and how the
 * dashboard is told.
 *
 * Chromium falls back to drawing in software when the card is blocklisted, its
 * driver crashed, or acceleration is off in the app's settings. There a
 * full-window `backdrop-filter` (every dialog's dimmed backdrop) is redrawn on
 * the processor for each frame the dialog changes, so every key typed into a
 * dialog waits on it (`perf.log`: `compositing=disabled_software` at start,
 * slow inputs whose time was spent waiting for the frame). The main process
 * hands the state to the dashboard's preload as an argument when the window is
 * made, and sends it again on every load and whenever Chromium's answer changes
 * (a late `gpu-info-update`, a GPU process that died); the preload marks the
 * page's root, and the dashboard's stylesheet drops the blur under that mark.
 */

/** The window argument that carries it into the preload. */
export const SOFTWARE_COMPOSITING_ARGUMENT = "--polaris-software-compositing";

/** The attribute on the page's root while it is drawn in software. */
export const SOFTWARE_COMPOSITING_ATTRIBUTE = "data-software-compositing";

/** Chromium's `gpu_compositing` value from `app.getGPUFeatureStatus()`: anything but enabled is drawn in software. */
export function isSoftwareCompositing(status: { readonly gpu_compositing?: string; } | null | undefined): boolean {
    const value = status?.gpu_compositing;
    return typeof value === "string" && value.length > 0 && !value.startsWith("enabled");
}
