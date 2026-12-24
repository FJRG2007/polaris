/**
 * The two ways of playing something on a device, behind one shape.
 *
 * Whichever a device speaks, the cast service sees `load`, the five controls and
 * a stream of `CastEvent`s. The Cast transport keeps a TLS link open and is told
 * of changes; the DLNA transport has no push, so it asks every couple of seconds
 * while a session lives. Nothing here knows about Polaris sessions or grants.
 *
 * Server-only.
 */

import type { CastEvent } from "./cast-session";
import {
    CastConnection,
    DEFAULT_MEDIA_RECEIVER,
    NS_MEDIA,
    NS_RECEIVER,
    PLATFORM_ID,
    loadPayload,
    parseMediaStatus,
    parseReceiverStatus,
    type LoadMedia
} from "./cast-protocol";
import { dlna, type Renderer } from "./dlna";

export interface Transport {
    load(media: LoadMedia): Promise<void>;
    play(): Promise<void>;
    pause(): Promise<void>;
    seek(seconds: number): Promise<void>;
    volume(level: number): Promise<void>;
    mute(muted: boolean): Promise<void>;
    stop(): Promise<void>;
    /** Release the link without touching what is playing. */
    close(): void;
}

type Emit = (event: CastEvent) => void;

const PLAYER = { PLAYING: "playing", PAUSED: "paused", BUFFERING: "buffering", LOADING: "buffering", IDLE: "idle" } as const;

export function castTransport(address: string, emit: Emit): Transport {
    const link = new CastConnection(address);
    let transportId: string | null = null;
    let mediaSessionId: number | null = null;
    let sessionId: string | null = null;
    let loading = true;

    link.onClose = () => emit({ type: "failed", message: "The device closed the connection." });
    link.onMessage = (message) => {
        const media = parseMediaStatus(message.payload);
        if (media) {
            mediaSessionId = media.mediaSessionId;
            // Idle straight after a load is the player taking the picture in.
            const finished = media.playerState === "IDLE" && !loading && media.idleReason === "FINISHED";
            if (media.playerState !== "IDLE") loading = false;
            if (media.playerState === "IDLE" && media.idleReason === "ERROR") {
                emit({ type: "failed", message: "The device could not play this." });
                return;
            }
            emit({ type: "status", player: PLAYER[media.playerState], position: media.position, duration: media.duration, finished });
            return;
        }
        const receiver = parseReceiverStatus(message.payload);
        if (receiver) {
            emit({ type: "status", player: "idle", volume: receiver.volume, muted: receiver.muted });
            // The app was closed from the TV's own remote.
            if (transportId && receiver.app === null && !loading) emit({ type: "stopped" });
        }
    };

    const toMedia = async <T>(payload: Record<string, unknown>): Promise<T> => {
        if (!transportId || mediaSessionId === null) throw new Error("Nothing is playing yet.");
        await link.request(transportId, NS_MEDIA, { ...payload, mediaSessionId });
        return undefined as T;
    };

    return {
        async load(media) {
            await link.open();
            emit({ type: "connected" });
            const launched = await link.request(PLATFORM_ID, NS_RECEIVER, { type: "LAUNCH", appId: DEFAULT_MEDIA_RECEIVER }, 20_000);
            const status = parseReceiverStatus(launched.payload);
            if (!status?.app) throw new Error("The device would not open its media player.");
            transportId = status.app.transportId;
            sessionId = status.app.sessionId;
            link.join(transportId);
            await link.request(transportId, NS_MEDIA, loadPayload(media, 0), 30_000);
        },
        play: () => toMedia({ type: "PLAY" }),
        pause: () => toMedia({ type: "PAUSE" }),
        seek: (seconds) => toMedia({ type: "SEEK", currentTime: seconds }),
        async volume(level) {
            await link.request(PLATFORM_ID, NS_RECEIVER, { type: "SET_VOLUME", volume: { level: Math.min(1, Math.max(0, level / 100)) } });
        },
        async mute(muted) {
            await link.request(PLATFORM_ID, NS_RECEIVER, { type: "SET_VOLUME", volume: { muted } });
        },
        async stop() {
            if (sessionId) await link.request(PLATFORM_ID, NS_RECEIVER, { type: "STOP", sessionId }).catch(() => undefined);
            link.close();
        },
        close: () => link.close()
    };
}

export function dlnaTransport(renderer: Renderer, emit: Emit): Transport {
    let timer: NodeJS.Timeout | null = null;
    let started = false;
    let failures = 0;

    const poll = async (): Promise<void> => {
        try {
            const status = await dlna.status(renderer);
            failures = 0;
            const player = status.state === "unknown" ? "buffering" : status.state === "stopped" ? "idle" : status.state;
            // Stopped after it has played is the end; stopped before is the start.
            emit({
                type: "status",
                player,
                position: status.position,
                duration: status.duration,
                volume: status.volume,
                muted: status.muted,
                finished: status.state === "stopped" && started
            });
            if (status.state === "playing") started = true;
        } catch {
            if (++failures >= 4) emit({ type: "failed", message: "The device stopped answering." });
        }
    };

    return {
        async load(media) {
            emit({ type: "connected" });
            await dlna.load(renderer, media.url, media.title, media.mime);
            timer = setInterval(() => void poll(), 2000);
            void poll();
        },
        play: async () => void (await dlna.play(renderer)),
        pause: async () => void (await dlna.pause(renderer)),
        seek: async (seconds) => void (await dlna.seek(renderer, seconds)),
        volume: (level) => dlna.volume(renderer, level),
        mute: (muted) => dlna.mute(renderer, muted),
        async stop() {
            if (timer) clearInterval(timer);
            timer = null;
            await dlna.stop(renderer).catch(() => undefined);
        },
        close() {
            if (timer) clearInterval(timer);
            timer = null;
        }
    };
}
