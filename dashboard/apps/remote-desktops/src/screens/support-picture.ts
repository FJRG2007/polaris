/**
 * The helped computer's video as pictures, over the browser's own decoder. A
 * decoder that fails is closed for good by the browser, so a new one takes its
 * place and waits for a keyframe; one that keeps failing, or a codec this
 * browser lacks, is reported instead of leaving a black screen.
 */

import type { SupportVideoChunk } from "@polaris/core/support-protocol";

export interface SupportPicture {
    /** What the next chunks are. */
    format(codec: string): void;
    chunk(chunk: SupportVideoChunk): void;
    close(): void;
}

export interface SupportPictureEvents {
    /** One picture to draw; closed as soon as this returns. */
    draw(frame: VideoFrame): void;
    /** Deltas make no picture until a keyframe arrives. */
    needKeyframe(): void;
    undecodable(value: boolean): void;
}

/** A decoder that falls further behind than this drops until the next keyframe. */
const DECODE_QUEUE = 8;
/** Decoders that may fail in a row, with no picture between, before giving up. */
const DECODER_FAILURES = 3;

export function createSupportPicture(events: SupportPictureEvents): SupportPicture {
    let decoder: VideoDecoder | null = null;
    let config: VideoDecoderConfig | null = null;
    let failures = 0;
    let waiting = true;

    function drop(): void {
        const held = decoder;
        decoder = null;
        if (held && held.state !== "closed") held.close();
    }

    function giveUp(): void {
        drop();
        config = null;
        events.undecodable(true);
    }

    function failed(from: VideoDecoder): void {
        if (from !== decoder) return;
        failures += 1;
        if (failures >= DECODER_FAILURES) return giveUp();
        start();
        if (decoder) events.needKeyframe();
    }

    function start(): void {
        drop();
        if (!config) return;
        waiting = true;
        const next: VideoDecoder = new VideoDecoder({
            output: (frame) => {
                if (next === decoder) {
                    failures = 0;
                    events.draw(frame);
                }
                frame.close();
            },
            error: () => failed(next)
        });
        decoder = next;
        try {
            next.configure(config);
        } catch {
            giveUp();
        }
    }

    return {
        format(codec) {
            failures = 0;
            events.undecodable(false);
            if (typeof VideoDecoder === "undefined") return giveUp();
            const asked: VideoDecoderConfig = { codec, optimizeForLatency: true };
            config = asked;
            start();
            void VideoDecoder.isConfigSupported(asked).then(
                ({ supported }) => {
                    if (!supported && config === asked) giveUp();
                },
                () => {
                    if (config === asked) giveUp();
                }
            );
        },
        chunk(chunk) {
            if (!decoder || decoder.state !== "configured") return;
            if (!chunk.keyframe && (waiting || decoder.decodeQueueSize > DECODE_QUEUE)) {
                waiting = true;
                return events.needKeyframe();
            }
            waiting = false;
            decoder.decode(
                new EncodedVideoChunk({
                    type: chunk.keyframe ? "key" : "delta",
                    timestamp: chunk.timestamp,
                    data: chunk.data
                })
            );
        },
        close() {
            config = null;
            drop();
        }
    };
}
