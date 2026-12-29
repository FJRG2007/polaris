/**
 * Starting a screen share without ever waiting forever on it.
 *
 * Every step between the press on Share and a picture the server has received
 * has a limit, and what runs out of time says which step it was (BUG-0493).
 * The server drops a publication it has had no media for ("publish time out"),
 * so the page watches for that itself.
 */

/** The steps of a share, as they are named in the console and `perf.log`. */
export type ShareStep = "handover" | "capture" | "publish";

/** How long each step is waited for. */
export const SHARE_STEP_MS: Record<ShareStep, number> = {
    handover: 5_000,
    capture: 20_000,
    publish: 20_000
};

/** How long a published share is given to reach the server. */
export const SHARE_MEDIA_MS = 12_000;
const SHARE_MEDIA_POLL_MS = 1_000;

/** What a share is brought down to when the path did not carry it, or is
 *  already known to be poor: 720p's pixels, one copy. */
export const SHARE_REDUCED = {
    maxPixels: 1280 * 720,
    encoding: { maxBitrate: 1_200_000, maxFramerate: 15 }
} as const;

export class ShareStartError extends Error {
    readonly step: ShareStep;

    constructor(step: ShareStep, cause?: unknown) {
        super(`the screen share failed at ${step}: ${cause instanceof Error ? cause.name : "timed out"}`);
        this.name = "ShareStartError";
        this.step = step;
    }
}

/**
 * `work`, or a `ShareStartError` once its step's time is up.
 *
 * @param late - What to do with an answer that arrives afterwards: a capture
 *   that opens after nobody is waiting for it has to be closed, not left on.
 */
export function withinStep<T>(step: ShareStep, work: Promise<T>, late?: (value: T) => void): Promise<T> {
    return new Promise<T>((resolve, reject) => {
        let over = false;
        const timer = setTimeout(() => {
            over = true;
            reject(new ShareStartError(step));
        }, SHARE_STEP_MS[step]);
        work.then(
            (value) => {
                clearTimeout(timer);
                if (over) late?.(value);
                else resolve(value);
            },
            (caught: unknown) => {
                clearTimeout(timer);
                if (!over) reject(caught);
            }
        );
    });
}

/**
 * Whether a published share's picture got anywhere.
 *
 * - `received`: the server reported on it, so it has had packets.
 * - `no-frames`: nothing was encoded - the capture or the encoder gave nothing.
 * - `not-received`: it was encoded and the server never reported on it.
 * - `unknown`: this browser offers nothing to tell by, which is never treated as
 *   a failure.
 */
export type ShareMedia = "received" | "no-frames" | "not-received" | "unknown";

interface SenderLike {
    getStats?: () => Promise<{ forEach(each: (report: Record<string, unknown>) => void): void }>;
}

export async function shareMedia(
    sender: SenderLike | null | undefined,
    waitMs: number = SHARE_MEDIA_MS
): Promise<ShareMedia> {
    if (!sender?.getStats) return "unknown";
    const until = Date.now() + waitMs;
    let encoded = false;
    let told = false;
    for (;;) {
        const stats = await Promise.race([
            sender.getStats().catch(() => null),
            new Promise<null>((resolve) => setTimeout(() => resolve(null), SHARE_MEDIA_POLL_MS))
        ]);
        let received = false;
        stats?.forEach((report) => {
            if (report.type === "remote-inbound-rtp") received = true;
            if (report.type !== "outbound-rtp") return;
            told = true;
            if (Number(report.framesEncoded ?? 0) > 0) encoded = true;
        });
        if (received) return "received";
        if (Date.now() >= until) break;
        await new Promise((resolve) => setTimeout(resolve, SHARE_MEDIA_POLL_MS));
    }
    if (!told) return "unknown";
    return encoded ? "not-received" : "no-frames";
}
