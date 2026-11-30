/**
 * A shared window that has stopped sending pictures, said to everybody.
 *
 * A window that is minimized - a game in full screen minimizes itself the moment
 * somebody switches away - gives the capturer nothing to film. The browser
 * sometimes mutes the track for it and sometimes just stops delivering frames,
 * and either way every viewer was left looking at a frozen last frame, or at an
 * empty tile when it happened before the first one, with nothing to say why.
 * Discord names this "Stream paused", on the sharer's side and the viewers', and
 * so does this: the sharer's browser decides, says it in a participant
 * attribute, and every viewer's tile draws it until the frames come back.
 *
 * Frames standing still only count on a window. A whole screen, or a tab, keeps
 * delivering frames while it is still, so a stop there is not a minimized window
 * and is left to the share heal (`call-share-heal`).
 */

/** The attribute a sharer sets to "1" while their share is paused. */
export const SHARE_PAUSED = "sharePaused";

/** How long a shared window's captured frame count may stand still before it
 *  is called paused. A visible window is filmed on the capturer's clock even
 *  when nothing in it moves, so a count that stands still this long is a window
 *  with nothing to film. */
export const SHARE_PAUSED_AFTER_MS = 6_000;

/** The captured frame count of a share, and when it last moved. */
export interface CaptureWatch {
    readonly frames: number;
    readonly since: number;
}

/** Fold a fresh captured frame count into the watch. */
export function watchCapture(
    previous: CaptureWatch | undefined,
    reading: { readonly frames: number | undefined; readonly at: number }
): CaptureWatch {
    const frames = reading.frames ?? 0;
    if (!previous || frames !== previous.frames) return { frames, since: reading.at };
    return previous;
}

/**
 * Whether a share is paused right now.
 *
 * `muted` is the browser's own signal and is believed for any surface. The rest
 * only applies to a window: one whose frames have stood still for
 * `SHARE_PAUSED_AFTER_MS`, or one being filmed at a single pixel, which is what
 * the older Windows capturer hands over for a minimized window.
 */
export function sharePaused(input: {
    readonly muted: boolean;
    readonly surface: string | undefined;
    readonly width?: number;
    readonly watch: CaptureWatch | undefined;
    readonly at: number;
}): boolean {
    if (input.muted) return true;
    if (input.surface !== "window" || !input.watch) return false;
    if (input.width !== undefined && input.width > 0 && input.width <= 1) return true;
    return input.at - input.watch.since >= SHARE_PAUSED_AFTER_MS;
}

/** Whether a participant's attributes say their share is paused. */
export function sharePausedOf(attributes: Record<string, string> | undefined): boolean {
    return attributes?.[SHARE_PAUSED] === "1";
}
