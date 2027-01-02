"use client";

/**
 * What a Polar call can look at: the person's camera or a shared screen. One at
 * a time, with its picture kept in a hidden video the frames are drawn from.
 * Sharing ends from the call's own button or from the browser's control, and
 * everything is let go when the call ends.
 */

import type { SightSource } from "@/lib/polar/realtime-link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { canShareScreen, isDenial, openScreen } from "@/app/(app)/chat/call-media";

/** Widest side of a frame sent to a model: it keeps one under the 256 KB a
 *  WebRTC data channel message may be. */
const FRAME_SIDE = 768;
const FRAME_QUALITY = 0.6;

export type SightError = "denied" | "failed";

export interface CallVision {
    source: SightSource | null;
    stream: MediaStream | null;
    error: SightError | null;
    /** Whether this browser can share a screen: phones cannot. */
    screenAvailable: boolean;
    camera: () => Promise<void>;
    screen: () => Promise<void>;
    /** The other camera, on a phone. */
    flip: () => Promise<void>;
    stop: () => void;
}

/** A picture of what a video element shows, or null before it has one. */
export function frameOf(video: HTMLVideoElement, side = FRAME_SIDE): string | null {
    const { videoWidth: width, videoHeight: height } = video;
    if (!width || !height) return null;
    const scale = Math.min(1, side / Math.max(width, height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    const context = canvas.getContext("2d");
    if (!context) return null;
    context.drawImage(video, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", FRAME_QUALITY);
}

function player(stream: MediaStream): HTMLVideoElement {
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.srcObject = stream;
    void video.play()?.catch(() => undefined);
    return video;
}

/** One frame of a screen the person picks, then the capture is let go. */
export async function captureScreenOnce(): Promise<File | null> {
    const stream = await openScreen({ frameRate: 5 });
    try {
        const video = player(stream);
        await new Promise((resolve) => {
            video.onloadeddata = resolve;
            setTimeout(resolve, 2000);
        });
        const picture = frameOf(video, 2048);
        return picture ? fileOfFrame(picture, "screen") : null;
    } finally {
        for (const track of stream.getTracks()) track.stop();
    }
}

/** A frame as the image file a message attaches. */
export function fileOfFrame(picture: string, name: "camera" | "screen"): File {
    const binary = atob(picture.slice(picture.indexOf(",") + 1));
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
    return new File([bytes], `${name}-${stamp}.jpg`, { type: "image/jpeg" });
}

export function useCallVision(): CallVision {
    const [shared, setShared] = useState<{ source: SightSource; stream: MediaStream } | null>(null);
    const [error, setError] = useState<SightError | null>(null);
    const current = useRef<MediaStream | null>(null);
    const facing = useRef<"environment" | "user">("environment");
    /** Counts opens, so a slow one that was overtaken is closed, not shown. */
    const turn = useRef(0);

    const release = useCallback(() => {
        for (const track of current.current?.getTracks() ?? []) track.stop();
        current.current = null;
    }, []);

    const stop = useCallback(() => {
        turn.current += 1;
        release();
        setShared(null);
    }, [release]);

    const open = useCallback(
        async (kind: "camera" | "screen", request: () => Promise<MediaStream>) => {
            const mine = ++turn.current;
            setError(null);
            try {
                const stream = await request();
                const track = stream.getVideoTracks()[0];
                if (mine !== turn.current || !track) {
                    for (const each of stream.getTracks()) each.stop();
                    return;
                }
                release();
                current.current = stream;
                // The browser's own "Stop sharing" ends it the same way.
                track.addEventListener("ended", () => {
                    if (current.current === stream) stop();
                });
                const video = player(stream);
                setShared({ stream, source: { kind, track, frame: () => frameOf(video) } });
            } catch (caught) {
                // Closing the picker is an answer, not a failure.
                if (mine !== turn.current || (caught as Error)?.name === "AbortError") return;
                setError(isDenial(caught) ? "denied" : "failed");
            }
        },
        [release, stop]
    );

    const camera = useCallback(
        () =>
            open("camera", () =>
                navigator.mediaDevices.getUserMedia({
                    video: { facingMode: { ideal: facing.current } }
                })
            ),
        [open]
    );
    const screen = useCallback(() => open("screen", () => openScreen({ frameRate: 5 })), [open]);
    const flip = useCallback(async () => {
        facing.current = facing.current === "user" ? "environment" : "user";
        // A phone holds one camera open at a time.
        release();
        await camera();
    }, [camera, release]);

    useEffect(
        () => () => {
            turn.current += 1;
            release();
        },
        [release]
    );

    return useMemo(
        () => ({
            source: shared?.source ?? null,
            stream: shared?.stream ?? null,
            error,
            screenAvailable: typeof navigator !== "undefined" && canShareScreen(),
            camera,
            screen,
            flip,
            stop
        }),
        [shared, error, camera, screen, flip, stop]
    );
}
