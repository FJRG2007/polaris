/**
 * The sharer's own view of the screen they are sharing, drawn at a fraction of
 * what goes out.
 *
 * It is a check that the share is up and shows the right thing, not something
 * to watch, yet it used to be the capture itself: the sharer's whole screen at
 * up to 60 fps, scaled and painted into a tile on top of the encoding, on the
 * same computer that was running the game being shared. That is measurable
 * work every frame, and with the entire screen shared it is also a picture of
 * itself that changes every frame, so the share never had a still moment to
 * send nothing (BUG-0156).
 *
 * So the tile is given a clone of the capture held to `PREVIEW_FPS` and
 * `PREVIEW_EDGE`. A clone has constraints of its own, so the track that is sent
 * - and the recording and pop-out, which take `localScreen` - keep everything.
 * A browser that refuses the constraints keeps an ordinary clone, which is
 * exactly what was drawn before.
 */

import { useEffect, useState } from "react";

/** Frames a second the sharer's own preview is drawn at. */
export const PREVIEW_FPS = 15;

/** Longest edge, in pixels, of the sharer's own preview. */
export const PREVIEW_EDGE = 1280;

/** What the preview clone is held to. Both edges, so an upright screen is
 *  bounded the same way as a wide one. */
export function previewConstraints(): MediaTrackConstraints {
    return {
        frameRate: { max: PREVIEW_FPS },
        width: { max: PREVIEW_EDGE },
        height: { max: PREVIEW_EDGE }
    };
}

/**
 * A lighter stream for the sharer's own screen tile, or the screen itself until
 * the clone is ready (and where the stream has no video to clone).
 */
export function useScreenPreview(screen: MediaStream | null): MediaStream | null {
    const [preview, setPreview] = useState<{ from: MediaStream; stream: MediaStream } | null>(null);
    useEffect(() => {
        const track = screen?.getVideoTracks()[0];
        if (!screen || !track || typeof track.clone !== "function") return;
        const copy = track.clone();
        // Applied before the tile gets it, so it never paints a full-rate frame.
        let live = true;
        const sent = track.getSettings().frameRate;
        void copy
            .applyConstraints(previewConstraints())
            .then(async () => {
                // A browser that reconfigures the capture itself for a clone
                // would slow what goes out too; the preview is never worth that.
                const after = track.getSettings().frameRate;
                if (sent !== undefined && after !== undefined && after < sent) await copy.applyConstraints({});
            })
            .catch(() => undefined)
            .then(() => {
                if (live) setPreview({ from: screen, stream: new MediaStream([copy]) });
            });
        return () => {
            live = false;
            copy.stop();
            setPreview(null);
        };
    }, [screen]);
    return preview && preview.from === screen ? preview.stream : screen;
}
