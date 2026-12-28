/**
 * What every `<video>` on a TV page shares.
 */

/**
 * A transparent pixel as the poster: without one, the Android WebView paints its
 * own large play icon over a video that has no frame yet, or no longer has one.
 */
export const BLANK_POSTER =
    "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";

/**
 * Ask for received media to be shown as soon as it can be, rather than held
 * back to smooth it. A floor, not a cap: the browser still buffers what the
 * network's jitter needs. Sound and picture get the same, so they stay together.
 */
export function playAtOnce(receiver: RTCRtpReceiver | undefined): void {
    if (!receiver) return;
    // Chromium 124 and later; older WebViews have the hint it replaced.
    if ("jitterBufferTarget" in receiver) receiver.jitterBufferTarget = 0;
    else if ("playoutDelayHint" in receiver) {
        (receiver as { playoutDelayHint: number }).playoutDelayHint = 0;
    }
}
