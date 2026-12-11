/**
 * A shared screen that puts itself back together.
 *
 * The outage this answers: a sharer's connection dropped and came back, the
 * media client republished the screen on its own, and the server took that
 * second publication badly - viewers were handed a share that said it was on
 * and never delivered a frame, until the sharer stopped and shared again by
 * hand. Two halves, one per end of the call, and both decided here so they can
 * be checked without a browser:
 *
 * - the sharer puts the screen up again cleanly after a reconnection, or after
 *   a publish that failed, on a short backoff and a fixed number of tries;
 * - a viewer whose subscription has not decoded a single frame for a while
 *   lets go of it and takes it again, a few times, and only says something when
 *   that has not worked.
 */

/** How long to wait before each republish of a shared screen, in order. The
 *  first gives the client's own republish a moment to land, so the clean one
 *  replaces it rather than racing it. One entry per try. */
export const SHARE_REPUBLISH_DELAYS_MS: readonly number[] = [2_000, 5_000, 15_000];

/** The wait before republish attempt `attempt` (0-based), or null once the
 *  tries are spent. */
export function republishDelay(attempt: number): number | null {
    if (!Number.isInteger(attempt) || attempt < 0) return null;
    return SHARE_REPUBLISH_DELAYS_MS[attempt] ?? null;
}

/**
 * Whether a reconnection left the shared screen needing a clean republish.
 *
 * `before` is the screen's publication sid when the connection started to
 * drop (undefined when that was not seen), `now` the one it has after. A
 * resume keeps the publication it had, which is still delivering, so putting
 * it up again would only blank every viewer for nothing. A full reconnect has
 * the client publish it again under a new sid, and that is the one to replace.
 */
export function republishAfterReconnect(
    before: string | null | undefined,
    now: string | null | undefined
): boolean {
    if (!before || !now) return true;
    return before !== now;
}

/** How long a subscription may go without its first decoded frame before it is
 *  taken again. Each further try waits one more of these. */
export const SHARE_STALL_MS = 5_000;

/** Resubscriptions before a viewer is told the screen is not arriving. */
export const SHARE_RESUBSCRIBE_TRIES = 3;

/** What one viewer knows about one shared screen it is subscribed to. */
export interface ShareWatch {
    /** The publication being watched. A new one starts the watch over. */
    readonly sid: string;
    /** Frames decoded at the last reading. */
    readonly frames: number;
    /** When the count last moved, or when this receiver started. */
    readonly since: number;
    /** Whether this receiver has decoded anything at all. */
    readonly decoded: boolean;
    /** Resubscriptions spent without a frame coming through. */
    readonly tries: number;
    /** Whether the viewer has already been told it is not arriving. */
    readonly gaveUp: boolean;
    /** Whole frames received at the last reading, decoded or not, when the
     *  receiver reports them. */
    readonly received?: number;
    /** When whole frames were first seen arriving with none of them decoded,
     *  after this receiver had decoded some: a stuck picture, not a still one. */
    readonly stuckSince?: number | null;
}

export type ShareVerdict = "wait" | "resubscribe" | "give-up";

/**
 * What to do about one shared screen, given a fresh frame count.
 *
 * A receiver that has never decoded a frame is what is judged. A screen nobody is
 * touching legitimately sends nothing at all once its picture has settled, so
 * a count that stops after it started is a still document, not a fault - and
 * resubscribing it every few seconds would be a blink for nothing. The outage
 * this exists for is the other shape: a publication that delivers nothing from
 * the start, which a fresh subscription after the sharer's republish always is.
 *
 * The one stall judged after the first frame is a picture stuck in the middle
 * of a stream: whole frames keep arriving (`received` climbs) while not one of
 * them is decoded - the decoder lost a frame and is waiting on a keyframe the
 * sharer never sends, so the viewer holds the last good picture while the game
 * goes on (BUG-0352). A still document receives nothing, so it is never this.
 *
 * `frames` is undefined when the receiver has no inbound report yet, which only
 * happens before its first packet - the same as a count of zero. `received` is
 * undefined when the receiver does not report it, and then only the first
 * frame is judged.
 */
export function watchShare(
    previous: ShareWatch | undefined,
    reading: {
        readonly sid: string;
        readonly frames: number | undefined;
        readonly received?: number;
        readonly at: number;
    }
): { watch: ShareWatch; verdict: ShareVerdict } {
    const frames = reading.frames ?? 0;
    const { received, at } = reading;
    if (!previous || previous.sid !== reading.sid) {
        return {
            watch: {
                sid: reading.sid,
                frames,
                since: at,
                decoded: frames > 0,
                tries: 0,
                gaveUp: false,
                received,
                stuckSince: null
            },
            verdict: "wait"
        };
    }
    // A count that moved, either way up or onto a new receiver that already has
    // something, is pictures arriving: whatever was wrong has mended.
    if (frames > previous.frames || (frames < previous.frames && frames > 0)) {
        return {
            watch: {
                sid: previous.sid,
                frames,
                since: at,
                decoded: true,
                tries: 0,
                gaveUp: false,
                received,
                stuckSince: null
            },
            verdict: "wait"
        };
    }
    if (frames < previous.frames) {
        // Back to zero: a new receiver after a resubscription. It has to show
        // its first frame like any other, timed from now.
        return {
            watch: { ...previous, frames, since: at, decoded: false, received, stuckSince: null },
            verdict: "wait"
        };
    }
    if (previous.gaveUp) return { watch: { ...previous, received }, verdict: "wait" };
    if (previous.decoded) {
        // Frames arriving and none decoded is a stuck picture; nothing arriving
        // at all is a screen nobody is touching, and is left alone.
        const arriving =
            received !== undefined && previous.received !== undefined && received > previous.received;
        const stuckSince = arriving ? (previous.stuckSince ?? at) : null;
        const watch = { ...previous, received, stuckSince };
        if (stuckSince === null || at - stuckSince < SHARE_STALL_MS * (previous.tries + 1)) {
            return { watch, verdict: "wait" };
        }
        if (previous.tries >= SHARE_RESUBSCRIBE_TRIES) {
            return { watch: { ...watch, gaveUp: true }, verdict: "give-up" };
        }
        return { watch: { ...watch, stuckSince: null, tries: previous.tries + 1 }, verdict: "resubscribe" };
    }
    if (at - previous.since < SHARE_STALL_MS * (previous.tries + 1)) {
        return { watch: { ...previous, received }, verdict: "wait" };
    }
    if (previous.tries >= SHARE_RESUBSCRIBE_TRIES) {
        return { watch: { ...previous, gaveUp: true, received }, verdict: "give-up" };
    }
    return {
        watch: { ...previous, since: at, tries: previous.tries + 1, received },
        verdict: "resubscribe"
    };
}
/**
 * A shared screen the sharer is capturing and not sending.
 *
 * The other half of a blank share, and the one only the sharer can see: the
 * publication went up, the screen is producing frames, and the sender has put
 * none of them on the wire - so every viewer holds a subscription that never
 * delivers its first frame, while the sharer's own preview looks perfect.
 * Stopping and sharing again was the only way out (BUG-0161). Now, once the
 * capture has been moving for `SHARE_UNSENT_MS` with not one frame sent, the
 * share is put up again on the same backoff a reconnection uses, at most once
 * per entry of `SHARE_REPUBLISH_DELAYS_MS` per pick.
 */
export const SHARE_UNSENT_MS = 4_000;

/** Frames counted on a shared screen's sender: captured from the screen, sent
 *  on any of its copies, and the width the capture is being filmed at. */
export interface ShareCounts {
    readonly captured: number;
    readonly sent: number;
    readonly width?: number;
    /** What the browser says is holding the sent copies back, when anything is. */
    readonly limitation?: string;
}

/** One entry of a sender's stats report, narrowed to what `shareCountsFrom`
 *  reads. */
export interface SendStatEntry {
    readonly type?: string;
    readonly kind?: string;
    readonly frames?: number;
    readonly width?: number;
    readonly framesSent?: number;
    readonly qualityLimitationReason?: string;
}

/** The counts a sender's report carries, or null when it has no capture yet. */
export function shareCountsFrom(entries: Iterable<SendStatEntry> | undefined): ShareCounts | null {
    if (!entries) return null;
    let captured: number | undefined;
    let width: number | undefined;
    let limitation: string | undefined;
    let sent = 0;
    for (const entry of entries) {
        if (entry.kind !== "video") continue;
        if (entry.type === "media-source") {
            captured = Math.max(captured ?? 0, entry.frames ?? 0);
            width = entry.width ?? width;
        } else if (entry.type === "outbound-rtp") {
            sent += entry.framesSent ?? 0;
            const reason = entry.qualityLimitationReason;
            if (reason && reason !== "none") limitation = reason;
        }
    }
    return captured === undefined ? null : { captured, sent, width, limitation };
}

/**
 * How often the sharer's own browser writes down how its share is doing.
 *
 * A share that freezes for viewers while the game goes on has three places to
 * stall - the capture (a GPU-drawn window filmed only when it changes, or not
 * at all), the encoder and the wire - and only the sharer's browser can tell
 * them apart (BUG-0352). So the captured and sent rates are compared over this
 * span and written to the console with what limits the sender.
 */
export const SHARE_HEALTH_EVERY_MS = 15_000;

/** Below this many captured frames a second a shared window is too slow to
 *  carry a game, whatever happens to its frames after. */
export const SHARE_SLOW_CAPTURE_FPS = 10;

/** One reading of a sender's counts, with when it was taken. */
export interface ShareSample extends ShareCounts {
    readonly at: number;
}

/** What went wrong between two readings, if anything did: frames captured and
 *  none sent, or a window captured too slowly to carry motion. */
export type ShareTrouble = "unsent" | "slow-capture";

export interface ShareHealth {
    readonly capturedFps: number;
    readonly sentFps: number;
    readonly trouble: ShareTrouble | null;
}

/** The captured and sent rates between two readings of the same share, or null
 *  when they cannot be compared (no time between them, or a new capture). */
export function shareHealth(
    before: ShareSample,
    after: ShareSample,
    surface: string | undefined
): ShareHealth | null {
    const seconds = (after.at - before.at) / 1000;
    if (seconds <= 0 || after.captured < before.captured) return null;
    const capturedFps = (after.captured - before.captured) / seconds;
    const sentFps = Math.max(0, after.sent - before.sent) / seconds;
    let trouble: ShareTrouble | null = null;
    if (capturedFps >= 1 && sentFps < 1) trouble = "unsent";
    else if (surface === "window" && capturedFps > 0 && capturedFps < SHARE_SLOW_CAPTURE_FPS) {
        trouble = "slow-capture";
    }
    return { capturedFps, sentFps, trouble };
}

/** What the sharer knows about whether its screen is leaving this browser. */
export interface SendWatch {
    /** The publication being watched. */
    readonly sid: string;
    readonly captured: number;
    /** Whether any frame has gone out on this publication. */
    readonly sent: boolean;
    /** When the capture was first seen moving with nothing sent, if it has been. */
    readonly movingSince: number | null;
    /** Republishes asked for on this pick, carried across publications. */
    readonly tries: number;
}

/** Fold a fresh reading of the sender into the watch, and say whether the share
 *  has to be put up again. */
export function watchSend(
    previous: SendWatch | undefined,
    reading: {
        readonly sid: string;
        readonly captured: number;
        readonly sent: number;
        readonly at: number;
    }
): { watch: SendWatch; republish: boolean; } {
    const { sid, captured, at } = reading;
    if (!previous || previous.sid !== sid) {
        return {
            watch: { sid, captured, sent: reading.sent > 0, movingSince: null, tries: previous?.tries ?? 0 },
            republish: false
        };
    }
    if (previous.sent || reading.sent > 0) {
        return { watch: { ...previous, captured, sent: true, movingSince: null }, republish: false };
    }
    const movingSince = previous.movingSince ?? (captured > previous.captured ? at : null);
    const watch = { ...previous, captured, movingSince };
    if (movingSince === null || at - movingSince < SHARE_UNSENT_MS) return { watch, republish: false };
    if (previous.tries >= SHARE_REPUBLISH_DELAYS_MS.length) return { watch, republish: false };
    return { watch: { ...watch, movingSince: null, tries: previous.tries + 1 }, republish: true };
}
