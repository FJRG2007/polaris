/**
 * The computer's screen as a live conversation sees it: one picture when the
 * person starts to speak and one after each step, never a video stream. The
 * computer decides what is in it; a protected app gives nothing.
 *
 * A picture is handed out once: a link that reads frames on a timer sends each
 * one a single time, and a link that takes a video track gets one frame drawn
 * per picture.
 *
 * Client-only.
 */

import type { ComputerGlance } from "@/lib/desktop-bridge";
import type { SightSource } from "@/lib/polar/realtime-link";

export interface ComputerSight {
    readonly source: SightSource & { fresh: () => Promise<string | null>; renew: () => void };
    /** Takes a picture, for a model that reads none: the screen in words. */
    describe(): Promise<string | null>;
    close(): void;
}

export interface SightEnv {
    /** A video track whose frames are only those drawn, and how to draw one. */
    track: () => { track: MediaStreamTrack; draw: (dataUrl: string) => void };
}

function canvasTrack(): ReturnType<SightEnv["track"]> {
    const canvas = document.createElement("canvas");
    // Zero frames a second: a frame exists only when one is requested.
    const track = canvas.captureStream(0).getVideoTracks()[0]!;
    return {
        track,
        draw: (dataUrl) => {
            const image = new Image();
            image.onload = () => {
                canvas.width = image.width;
                canvas.height = image.height;
                canvas.getContext("2d")?.drawImage(image, 0, 0);
                (track as MediaStreamTrack & { requestFrame?: () => void }).requestFrame?.();
            };
            image.src = dataUrl;
        }
    };
}

export function createComputerSight(
    glance: (image: boolean) => Promise<ComputerGlance | null>,
    env: SightEnv = { track: canvasTrack }
): ComputerSight {
    const video = env.track();
    let pending: string | null = null;
    /** Only the newest request may leave a picture behind. */
    let asked = 0;

    const fresh = async () => {
        const mine = ++asked;
        const seen = await glance(true).catch(() => null);
        if (mine !== asked) return null;
        const url = seen?.image ? `data:image/jpeg;base64,${seen.image}` : null;
        pending = url;
        if (url) video.draw(url);
        return url;
    };

    return {
        source: {
            kind: "screen",
            track: video.track,
            frame: () => {
                const once = pending;
                pending = null;
                return once;
            },
            renew: () => void fresh(),
            fresh: async () => {
                const url = await fresh();
                // Handed out here, so a timer does not send it again.
                pending = null;
                return url;
            }
        },
        describe: async () => (await glance(false).catch(() => null))?.text ?? null,
        close: () => {
            asked += 1;
            pending = null;
            video.track.stop();
        }
    };
}
