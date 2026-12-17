"use client";

/**
 * The picture on a tile, and the icon it falls back to.
 *
 * The rule the whole thumbnail path is built on is that an original is read at
 * most once, ever - and this is the half of it that decides when "once"
 * happens. Nothing is requested while a folder is listed. A tile watches for
 * itself coming near the screen and asks then, so scrolling straight through a
 * folder of four hundred photographs opens none of them.
 *
 * Everything else here is about not making it worse than the icon it replaces:
 *
 *   - A name that can never have a picture never renders an image at all, so it
 *     costs no request to find that out.
 *   - The icon is what is drawn until a picture arrives, and what it goes back
 *     to if none does. There is no spinner and no empty box: a tile that is
 *     thinking looks exactly like a tile that has finished, because the answer
 *     is usually "keep the icon" and a flicker between the two is worse than
 *     either.
 *   - The version is in the URL, so the browser can hold the answer for a year
 *     and an edited file is a different address rather than a stale picture.
 *
 * A video is the exception, and it is drawn here rather than on the server. The
 * server would have to hold a decoder to open one, and the browser already has
 * one: it is handed the address of the file, asked for the metadata and one
 * frame a moment in, and it fetches only the bytes it needs to answer - the
 * download route honors Range, so a four-gigabyte film costs the first chunk of
 * it and nothing else. A tenth of a second in rather than the very first frame,
 * which in most recordings is black.
 */

import { cn } from "@polaris/ui";
import { useEffect, useRef, useState } from "react";
import { readStoredStill, storableStill, writeStoredStill } from "@/lib/drive/still-store";
import { ENCRYPTED_SOURCE } from "./types";
import {
    cachedStill,
    encodeStill,
    loseInterest,
    pictureArrived,
    rememberPicture,
    stillFailed,
    stillFor,
    stillKey
} from "@/lib/drive/video-still";

/** How far ahead of the viewport a tile starts asking. Roughly one screen, so
 *  the picture is usually there by the time somebody scrolls to it, and a fast
 *  scroll past still opens nothing. */
const LOOKAHEAD = "300px";

/** How big a still taken out of a video is kept. The tile is small, and a
 *  full-size frame would be held in memory once per file in the folder. */
const STILL_EDGE = 320;

/** How long a clip may take to give up one frame before the tile keeps its
 *  icon, so a file that never answers cannot hold a drawing slot for good. */
const FRAME_TIMEOUT_MS = 20_000;

/**
 * Take one frame out of a video and let the video go.
 *
 * Not a `<video>` left on the tile. A media element is a page subresource:
 * a folder of clips left the browser showing its loading state - the busy
 * cursor and the spinning tab - for as long as any of them were still
 * settling, and each one held a connection and a decoder while it did. So
 * the element is made here, never rendered, asked for one frame, drawn onto
 * a canvas and torn down, and what is returned is a still.
 *
 * Same-origin, so the canvas is not tainted and can be read back. A format
 * the browser cannot open, or one that does not answer, gives null and the tile
 * keeps its icon, which is the same outcome as a picture the server could not
 * draw.
 */
function drawFrame(source: string): Promise<string | null> {
    return new Promise((resolve) => {
        const video = document.createElement("video");
        video.muted = true;
        video.playsInline = true;
        video.preload = "metadata";
        video.crossOrigin = "use-credentials";
        let finished = false;
        const finish = (still: string | null) => {
            if (finished) return;
            finished = true;
            clearTimeout(timer);
            video.removeAttribute("src");
            video.load();
            resolve(still);
        };
        const timer = setTimeout(() => finish(null), FRAME_TIMEOUT_MS);
        video.addEventListener(
            "seeked",
            () => {
                const canvas = document.createElement("canvas");
                // The tile is small, and a full-size frame would be held in
                // memory once per file in the folder.
                const scale = Math.min(1, STILL_EDGE / Math.max(video.videoWidth || 1, 1));
                canvas.width = Math.max(1, Math.round((video.videoWidth || 1) * scale));
                canvas.height = Math.max(1, Math.round((video.videoHeight || 1) * scale));
                try {
                    canvas.getContext("2d")?.drawImage(video, 0, 0, canvas.width, canvas.height);
                    finish(encodeStill(canvas));
                } catch {
                    // A frame that cannot be read is a tile that keeps its icon.
                    finish(null);
                }
            },
            { once: true }
        );
        video.addEventListener("error", () => finish(null), { once: true });
        // A tenth of a second in rather than the very first frame, which in most
        // recordings is black. Seeking is what makes the browser fetch only the
        // part it needs, since the download route honors Range.
        video.addEventListener(
            "loadedmetadata",
            () => {
                video.currentTime = Math.min(0.1, video.duration || 0.1);
            },
            { once: true }
        );
        video.src = source;
    });
}

/**
 * Whether a frame of this file may be kept on the device.
 *
 * Asked of the server, because a tile cannot tell whether a folder sits under an
 * access lock: one byte of the file is read with the same purpose the frame was,
 * and the route says so in a header when the path is gated. A refusal, a failure
 * or no answer all mean no.
 */
async function mayKeep(source: string): Promise<boolean> {
    try {
        const answer = await fetch(source, {
            headers: { range: "bytes=0-0" },
            credentials: "same-origin"
        });
        await answer.body?.cancel();
        return answer.ok && answer.headers.get("x-polaris-gated") !== "1";
    } catch {
        return false;
    }
}

/** Where a tile's picture comes from: the drawn thumbnail, and the file itself
 *  for a video the browser takes a frame out of. Drive's own routes by default;
 *  a public share hands in its token routes. */
export interface ThumbnailUrls {
    readonly picture: string;
    readonly video: string;
}

/** The addresses for a file in one of the signed-in reader's own drives. */
export function driveThumbnailUrls(
    connectionId: string,
    path: string,
    version: string
): ThumbnailUrls {
    const c = encodeURIComponent(connectionId);
    const p = encodeURIComponent(path);
    return {
        picture: `/api/drive/thumbnail?c=${c}&p=${p}&v=${encodeURIComponent(version)}`,
        video: `/api/drive/download?c=${c}&p=${p}&disposition=inline&purpose=thumbnail`
    };
}

export function EntryThumbnail({
    connectionId = "",
    urls,
    path,
    version,
    moving = false,
    fill = false,
    className,
    children
}: {
    /** The drive the file is in, for Drive's own routes. Unused with `urls`. */
    readonly connectionId?: string;
    /** Where the picture is read from instead of Drive's own routes. */
    readonly urls?: ThumbnailUrls;
    readonly path: string;
    /** A video, which the browser draws for itself from the file rather than
     *  being handed a picture the server made. */
    readonly moving?: boolean;
    /** Crop the picture to fill the whole box, as a photo tile does, rather
     *  than fit it inside with its own proportions. */
    readonly fill?: boolean;
    /** What makes this file this version of itself - when it changed and how big
     *  it is. In the URL so the answer can be cached forever and still never be
     *  wrong. */
    readonly version: string;
    readonly className?: string;
    /** The icon, drawn until a picture arrives and kept if none does. */
    readonly children: React.ReactNode;
}) {
    const holder = useRef<HTMLSpanElement>(null);
    // The file itself for a video, which is seeked and read a frame at a time,
    // and the picture the server drew for everything else.
    const from = urls ?? driveThumbnailUrls(connectionId, path, version);
    const source = moving ? from.video : from.picture;
    const shared = Boolean(urls);
    /** What a drawn frame is kept under: where it is read from and which
     *  version of the file that is. Null for everything that is not a video. */
    const frameId = moving ? stillKey(source, version) : null;
    const returning = !moving && pictureArrived(source);
    const [asked, setAsked] = useState(returning);
    const [drawn, setDrawn] = useState(returning);
    /** The frame taken out of a video, as a still. Null for everything else and
     *  until it has been taken - and already there on the first render when the
     *  grid has been drawn before, so coming back to a folder paints its videos
     *  with no icon in between. */
    const [frame, setFrame] = useState<string | null>(() =>
        frameId ? cachedStill(frameId) : null
    );
    /** The file this state was last made for, so a render for the same file does
     *  not throw away what it holds. */
    const identity = `${connectionId}|${path}|${version}|${source}`;
    const [seen, setSeen] = useState(identity);
    if (seen !== identity) {
        // A new file in the same tile is a new question - answered at once if the
        // frame is already held.
        setSeen(identity);
        setAsked(returning);
        setDrawn(returning);
        setFrame(frameId ? cachedStill(frameId) : null);
    }

    // Ask for the frame once the tile is near the screen, unless it is already
    // held or was tried a moment ago and could not be drawn. Shared with any
    // other tile asking for the same file, and bounded - see `video-still`.
    useEffect(() => {
        if (!asked || !frameId || frame || stillFailed(frameId)) return;
        let live = true;
        // On the device only for the signed-in reader's own drives: a public
        // share's frames stay in memory, and an encrypted drive's are never
        // written anywhere.
        const store =
            shared || connectionId === ENCRYPTED_SOURCE
                ? undefined
                : {
                      read: () => readStoredStill(frameId),
                      write: async (still: string) => {
                          if (storableStill(still) && (await mayKeep(source))) {
                              await writeStoredStill(frameId, still);
                          }
                      }
                  };
        void stillFor(frameId, () => drawFrame(source), store).then((still) => {
            if (live && still) setFrame(still);
        });
        return () => {
            live = false;
            loseInterest(frameId);
        };
    }, [asked, frameId, frame, source, shared, connectionId]);

    useEffect(() => {
        if (asked) return;
        const node = holder.current;
        if (!node) return;
        // Without the observer - an old browser, a test - the tile simply asks,
        // which is the behavior a grid had before any of this and not a
        // failure.
        if (typeof IntersectionObserver !== "function") {
            setAsked(true);
            return;
        }
        const watch = new IntersectionObserver(
            (entries) => {
                if (entries.some((entry) => entry.isIntersecting)) {
                    setAsked(true);
                    watch.disconnect();
                }
            },
            { rootMargin: LOOKAHEAD }
        );
        watch.observe(node);
        return () => watch.disconnect();
    }, [asked, connectionId, path, version]);

    return (
        <span
            ref={holder}
            // Found by the preview, which grows the file's picture out of it.
            data-drive-thumbnail={path}
            className={cn("relative flex items-center justify-center", className)}
        >
            {/* The icon is what is there until a picture is, and it goes the
                moment one arrives - whichever of the two arrived. A video's
                frame sets `frame` rather than `drawn`, and leaving the icon out
                of that put a film strip on top of the still. */}
            {drawn || frame ? null : children}
            {frame ? (
                <img src={frame} alt="" draggable={false} className={pictureClass(fill)} />
            ) : null}
            {asked && !moving ? (
                <img
                    src={source}
                    alt=""
                    decoding="async"
                    draggable={false}
                    // Marks a picture that has not arrived, for the preview
                    // that grows out of the tile and must not grow out of it.
                    data-pending={drawn ? undefined : ""}
                    onLoad={() => {
                        rememberPicture(source);
                        setDrawn(true);
                    }}
                    // A file that cannot be drawn answers 404, which is not an
                    // error: it is how a tile is told to keep its icon.
                    onError={() => setDrawn(false)}
                    // Not `display: none` while it loads, and not `loading="lazy"`:
                    // a lazy image with no box is never in the viewport, so the
                    // browser never fetched it, `onLoad` never fired, and every
                    // tile kept its icon forever. The observer above already
                    // decides when to ask; until the picture arrives it is
                    // invisible and out of the flow instead.
                    className={cn(pictureClass(fill), drawn ? "" : "invisible absolute")}
                />
            ) : null}
        </span>
    );
}

function pictureClass(fill: boolean): string {
    return fill ? "size-full object-cover" : "max-h-full max-w-full rounded-sm object-contain";
}
