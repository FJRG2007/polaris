/**
 * The remote desktop's size, worked out from the space the stage has.
 *
 * The stage re-fits the moment the phone turns or the on-screen keyboard
 * opens, since that is only CSS. Asking the remote side for a new resolution is
 * not: an RDP host renegotiates its display for every request, so the screen
 * waits for the size to settle (`RESIZE_SETTLE_MS`) and then asks once, and
 * only when the size it would ask for actually differs.
 */

export const MIN_WIDTH = 640;
export const MIN_HEIGHT = 480;
/** What RDP's display control channel accepts at most, per side. */
export const MAX_SIDE = 8192;
export const RESIZE_SETTLE_MS = 400;

export interface RemoteSize {
    readonly width: number;
    readonly height: number;
}

const even = (value: number) => Math.floor(value / 2) * 2;
const side = (value: number, low: number) => Math.min(MAX_SIDE, Math.max(low, even(Number.isFinite(value) ? value : 0)));

/** The resolution for a stage of `width` x `height`: even, within bounds. */
export function remoteSize(width: number, height: number): RemoteSize {
    return { width: side(width, MIN_WIDTH), height: side(height, MIN_HEIGHT) };
}

/** The size to ask the remote side for, or null when it already has it. */
export function resizeTarget(width: number, height: number, previous: RemoteSize | null): RemoteSize | null {
    const next = remoteSize(width, height);
    if (previous && previous.width === next.width && previous.height === next.height) return null;
    return next;
}

/**
 * Calls `apply` once the stage has stopped changing size for `delay`
 * milliseconds, with the size it ended at. `cancel` drops a pending call.
 */
export function settle(apply: (size: RemoteSize) => void, delay = RESIZE_SETTLE_MS) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    return {
        push(size: RemoteSize) {
            clearTimeout(timer);
            timer = setTimeout(() => apply(size), delay);
        },
        cancel() {
            clearTimeout(timer);
        }
    };
}
