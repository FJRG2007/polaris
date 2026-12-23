/**
 * The hidden page a session streams from: the relay socket (`support-wire.ts`),
 * and the screen encoded with the system's video encoder. The main process
 * decides when capture starts; this page is only handed a screen after Allow.
 */

import { HostWire } from "./support-wire";
import type { StreamCommand, StreamEvent } from "@/shared/support";

declare global {
    interface Window {
        polarisSupportStream: { emit(event: StreamEvent): void; onCommand(listener: (command: StreamCommand) => void): void; };
        startCapture(displayId: string): Promise<void>;
    }
}

/** Chromium's frame reader, which the DOM types do not carry yet. */
declare const MediaStreamTrackProcessor: new (init: { track: MediaStreamTrack; }) => { readonly readable: ReadableStream<VideoFrame>; };

const FPS = 15;
const BITRATE = 2_500_000;
/** A keyframe this often anyway: the relay may drop video, and a viewer must recover without asking. */
const KEYFRAME_EVERY = FPS * 4;
const PING_MS = 30_000;
/** H.264 first (every browser decodes it), VP8 where the system has no H.264 encoder. */
const CODECS: readonly string[] = ["avc1.42E028", "vp8"];

const bridge = window.polarisSupportStream;
let wire: HostWire | null = null;
let ping: ReturnType<typeof setInterval> | null = null;
let capture: { stop: () => void; } | null = null;

/** Bumped by every start and stop, so a screen that arrives late is let go. */
let turn = 0;

function stopCapture(): void {
    turn += 1;
    capture?.stop();
    capture = null;
}

function stop(): void {
    stopCapture();
    if (ping) clearInterval(ping);
    ping = null;
}

async function encoderConfig(width: number, height: number): Promise<VideoEncoderConfig> {
    for (const codec of CODECS) {
        const config: VideoEncoderConfig = {
            codec,
            width,
            height,
            bitrate: BITRATE,
            framerate: FPS,
            latencyMode: "realtime",
            ...(codec.startsWith("avc1") ? { avc: { format: "annexb" } } : {})
        };
        if ((await VideoEncoder.isConfigSupported(config)).supported) return config;
    }
    throw new Error("No encoder");
}

window.startCapture = async (displayId: string): Promise<void> => {
    stopCapture();
    const mine = turn;
    const current = wire;
    if (!current) return;
    const stream = await navigator.mediaDevices.getDisplayMedia({
        audio: false,
        video: { frameRate: { max: FPS }, width: { max: 1920 }, height: { max: 1200 } }
    });
    const [track] = stream.getVideoTracks();
    if (!track || wire !== current || mine !== turn) {
        for (const each of stream.getTracks()) each.stop();
        return;
    }
    let encoder: VideoEncoder | null = null;
    let size = "";
    let count = 0;
    let stopped = false;
    const reader = new MediaStreamTrackProcessor({ track }).readable.getReader();
    const failed = () => {
        if (!stopped) bridge.emit({ type: "capture-failed" });
    };
    capture = {
        stop: () => {
            stopped = true;
            void reader.cancel().catch(() => undefined);
            track.stop();
            if (encoder && encoder.state !== "closed") encoder.close();
        }
    };
    track.addEventListener("ended", failed);
    void (async () => {
        for (;;) {
            const { done, value: frame } = await reader.read();
            if (done || stopped) {
                frame?.close();
                return;
            }
            // Even sides: H.264 refuses odd ones.
            const width = frame.displayWidth & ~1;
            const height = frame.displayHeight & ~1;
            if (size !== `${width}x${height}`) {
                const config = await encoderConfig(width, height);
                if (stopped) {
                    frame.close();
                    return;
                }
                if (encoder && encoder.state !== "closed") encoder.close();
                encoder = new VideoEncoder({
                    output: (chunk) => {
                        const data = new Uint8Array(chunk.byteLength);
                        chunk.copyTo(data);
                        current.video({ keyframe: chunk.type === "key", timestamp: chunk.timestamp, data });
                    },
                    error: failed
                });
                encoder.configure(config);
                size = `${width}x${height}`;
                current.needsKeyframe = true;
                void current.control({ type: "video-format", display: displayId, codec: config.codec, width, height });
            }
            // Paused, or the encoder behind: skip the frame rather than queue it.
            if (current.sharing && encoder && encoder.encodeQueueSize <= 2) {
                encoder.encode(frame, { keyFrame: current.needsKeyframe || count % KEYFRAME_EVERY === 0 });
                count += 1;
            }
            frame.close();
        }
    })().catch(failed);
};

bridge.onCommand((command) => {
    if (command.type === "start") {
        const socket = new WebSocket(command.config.url, [command.config.token]);
        socket.binaryType = "arraybuffer";
        const next = new HostWire(
            command.config,
            {
                send: (data) => {
                    if (socket.readyState === WebSocket.OPEN) socket.send(data as string);
                },
                close: () => socket.close(),
                get bufferedAmount() {
                    return socket.bufferedAmount;
                }
            },
            (event) => {
                if (event.type === "closed" || event.type === "peer-left") stop();
                bridge.emit(event);
            }
        );
        wire = next;
        socket.addEventListener("open", () => {
            next.opened();
            ping = setInterval(() => next.ping(), PING_MS);
        });
        socket.addEventListener("message", (event) => {
            void next.message(typeof event.data === "string" ? event.data : new Uint8Array(event.data as ArrayBuffer));
        });
        socket.addEventListener("close", () => {
            stop();
            next.closed();
        });
        return;
    }
    if (!wire) return;
    if (command.type === "consent") wire.consent(command.decision);
    else if (command.type === "displays") wire.setDisplays(command.displays);
    else if (command.type === "pause") wire.pause(command.paused);
    else {
        stop();
        wire.end(command.reason);
        wire = null;
    }
});
