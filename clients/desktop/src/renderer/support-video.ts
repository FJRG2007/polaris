/**
 * Which codec a picture is encoded with, and when a frame is encoded. Free of
 * the DOM, for the tests.
 */

/** The most macroblocks one H.264 level 4.0 picture holds; 1920x1200 is past it. */
const LEVEL_4_MACROBLOCKS = 8192;

/** H.264 first (every browser decodes it), VP8 where the system has no H.264 encoder. */
export function codecsFor(width: number, height: number): readonly string[] {
    const macroblocks = Math.ceil(width / 16) * Math.ceil(height / 16);
    return [macroblocks > LEVEL_4_MACROBLOCKS ? "avc1.42E032" : "avc1.42E028", "vp8"];
}

/** A keyframe this often anyway: the relay may drop video, and a viewer must recover without asking. */
export const KEYFRAME_MS = 4_000;
/** How often the kept picture is looked at, and how long it waits for a newer one first. */
export const REPEAT_MS = 250;

export interface PacedFrame {
    readonly timestamp: number;
    close(): void;
}

export interface PacerDeps<Frame extends PacedFrame> {
    /** Whether a frame may be encoded now: sharing, and the encoder keeping up. */
    readonly ready: () => boolean;
    readonly needsKeyframe: () => boolean;
    readonly encode: (frame: Frame, timestamp: number, keyFrame: boolean) => void;
    /** Milliseconds, never going back. */
    readonly now: () => number;
}

/**
 * Holds the last picture captured. A screen that stops changing stops sending
 * frames, so a viewer owed a picture (after Resume, a skipped frame or a
 * keyframe request) is sent this one again.
 */
export class FramePacer<Frame extends PacedFrame> {
    #latest: Frame | null = null;
    #arrivedAt = 0;
    #owed = false;
    #sentAt = Number.NEGATIVE_INFINITY;
    #keyAt = Number.NEGATIVE_INFINITY;
    #timestamp = -1;

    constructor(private readonly deps: PacerDeps<Frame>) {}

    /** Takes the frame over: it is closed when a newer one replaces it. */
    frame(frame: Frame): void {
        this.#latest?.close();
        this.#latest = frame;
        this.#arrivedAt = this.deps.now();
        this.#owed = true;
        this.#send();
    }

    tick(): void {
        const now = this.deps.now();
        if (now - Math.max(this.#sentAt, this.#arrivedAt) < REPEAT_MS) return;
        if (this.#owed || this.#keyframeDue(now)) this.#send();
    }

    close(): void {
        this.#latest?.close();
        this.#latest = null;
    }

    #keyframeDue(now: number): boolean {
        return this.deps.needsKeyframe() || now - this.#keyAt >= KEYFRAME_MS;
    }

    #send(): void {
        const frame = this.#latest;
        if (!frame || !this.deps.ready()) return;
        const now = this.deps.now();
        const keyFrame = this.#keyframeDue(now);
        // Encoders refuse time that stands still or goes back.
        const timestamp = Math.max(this.#timestamp + 1, Math.round(frame.timestamp + (now - this.#arrivedAt) * 1000));
        this.deps.encode(frame, timestamp, keyFrame);
        this.#timestamp = timestamp;
        this.#sentAt = now;
        if (keyFrame) this.#keyAt = now;
        this.#owed = false;
    }
}
