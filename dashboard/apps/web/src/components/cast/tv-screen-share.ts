/**
 * This browser's screen on a Polaris TV.
 *
 * Held outside any screen, so walking around Polaris keeps sharing (the bar in
 * the shell is the way to stop it). The media goes through the call server every
 * chat call uses, in a room of its own where the TV only watches, and the screen
 * is opened the way a call opens it, so the desktop app's picker serves here too.
 *
 * Either end stops it: Stop here, the browser's own "stop sharing", or Back on
 * the TV, which this learns by asking how the session is doing.
 */

import { openScreen } from "@/app/(app)/chat/call-media";
import { callServerUrl } from "@/app/(app)/chat/call-address";

export interface TvShare {
    readonly device: string;
    readonly phase: "starting" | "waiting" | "sharing" | "stopped";
    /** Why it stopped by itself: a sentence from the server, or one of the TV's reasons. */
    readonly error: string | null;
    readonly reason: "notOpened" | "lost" | "failed" | null;
}

const POLL_MS = 3_000;
// Sixty frames where the source has them: a browser captures at thirty unless
// asked for more. 1080p, which is what the television is.
const SCREEN = {
    frameRate: { ideal: 60, max: 60 },
    width: { max: 1920 },
    height: { max: 1080 }
};
/** A ceiling: the browser's bandwidth estimate keeps it under what the line has. */
const SCREEN_ENCODING = { maxBitrate: 10_000_000, maxFramerate: 60 };

let share: TvShare | null = null;
let end: (() => void) | null = null;
const listeners = new Set<() => void>();

function publish(next: TvShare | null): void {
    share = next;
    for (const listener of listeners) listener();
}

export function watchTvShare(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

export const tvShare = (): TvShare | null => share;

/** Stops sharing, and clears a notice left by a share that ended by itself. */
export function stopTvShare(): void {
    end?.();
    end = null;
    publish(null);
}

function control(sessionId: string): Promise<unknown> {
    return fetch(`/api/cast/sessions/${sessionId}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ command: "stop" }),
        keepalive: true
    }).catch(() => undefined);
}

/**
 * Ask for a screen and put it on the TV. Call from a press: the browser only
 * offers its picker to one. A canceled picker changes nothing.
 */
export async function startTvShare(
    tv: { readonly keyId: string; readonly name: string },
    title: string,
    failed: string
): Promise<void> {
    let stream: MediaStream;
    try {
        stream = await openScreen(SCREEN);
    } catch (caught) {
        const name = (caught as Error)?.name;
        if (name !== "AbortError" && name !== "NotAllowedError") {
            stopTvShare();
            publish({ device: tv.name, phase: "stopped", error: failed, reason: null });
        }
        return;
    }
    // Only now: a canceled picker leaves a running share as it was.
    stopTvShare();

    let sessionId: string | null = null;
    let room: { disconnect: () => Promise<void> } | null = null;
    let timer: ReturnType<typeof setInterval> | undefined;
    let over = false;
    const leave = (): void => {
        if (sessionId) void control(sessionId);
    };
    const release = (): void => {
        over = true;
        clearInterval(timer);
        window.removeEventListener("pagehide", leave);
        for (const track of stream.getTracks()) track.stop();
        void room?.disconnect().catch(() => undefined);
        leave();
    };
    const stoppedBy = (error: string | null, reason: TvShare["reason"]): void => {
        if (over) return;
        release();
        end = null;
        publish(
            error || reason ? { device: tv.name, phase: "stopped", error, reason } : null
        );
    };
    end = release;
    window.addEventListener("pagehide", leave);
    publish({ device: tv.name, phase: "starting", error: null, reason: null });
    // The browser's own "stop sharing" ends the track, not the page.
    stream.getVideoTracks()[0]?.addEventListener("ended", () => stoppedBy(null, null));

    try {
        const response = await fetch("/api/cast/tv-screen", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ tv: tv.keyId, title })
        });
        const answer = (await response.json()) as {
            error?: string;
            session?: { id: string };
            call?: { url: string; token: string };
        };
        if (!response.ok || !answer.session || !answer.call) {
            return stoppedBy(answer.error ?? failed, null);
        }
        sessionId = answer.session.id;
        if (over) return leave();
        const { Room, Track } = await import("livekit-client");
        const joined = new Room();
        room = joined;
        await joined.connect(callServerUrl(answer.call.url), answer.call.token);
        if (over) return void joined.disconnect();
        for (const track of stream.getTracks()) {
            if (track.kind !== "video") {
                await joined.localParticipant.publishTrack(track, {
                    source: Track.Source.ScreenShareAudio,
                    // A video's sound rather than a voice: no gaps cut into the
                    // quiet parts, and the bits music needs.
                    dtx: false,
                    audioPreset: { maxBitrate: 96_000 }
                });
                continue;
            }
            // Moving pictures: under pressure give up size, never frames.
            track.contentHint = "motion";
            await joined.localParticipant.publishTrack(track, {
                source: Track.Source.ScreenShare,
                // H.264 is what a television decodes in hardware, and usually
                // what the sender encodes in hardware too. A viewer without it is
                // sent the client's VP8 backup.
                videoCodec: "h264",
                screenShareEncoding: SCREEN_ENCODING,
                degradationPreference: "maintain-framerate",
                // One size: it has one viewer.
                simulcast: false
            });
        }
    } catch (caught) {
        console.warn("tv share: could not start:", caught);
        return stoppedBy(failed, null);
    }

    publish({ device: tv.name, phase: "waiting", error: null, reason: null });
    timer = setInterval(() => {
        void fetch("/api/cast/sessions")
            .then(async (response) => {
                if (!response.ok || over) return;
                const { sessions } = (await response.json()) as {
                    sessions: {
                        id: string;
                        state: { phase: string };
                        reason?: TvShare["reason"];
                    }[];
                };
                // It may have been stopped while the answer was on its way.
                if (over) return;
                const mine = sessions.find((one) => one.id === sessionId);
                if (!mine) return stoppedBy(failed, null);
                const { phase } = mine.state;
                if (phase === "ended" || phase === "failed") {
                    return stoppedBy(null, mine.reason ?? null);
                }
                if (phase === "playing" && share?.phase === "waiting") {
                    publish({ device: tv.name, phase: "sharing", error: null, reason: null });
                }
            })
            .catch(() => undefined);
    }, POLL_MS);
}
