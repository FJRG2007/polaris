/**
 * Recorded media is played by Polaris's own player, everywhere.
 *
 * `components/media-player.tsx` is one set of controls, speeds and picture
 * adjustments in every browser. A screen that writes its own `<video>` gets the
 * browser's instead and none of the rest, which is how a camera's timeline came
 * to look like another product. Every element in the repo is listed here with
 * why it is not a player, and how many the file holds, so a new one fails.
 */

import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";

const ROOT = join(__dirname, "../../../..");

const LIVE_CAPTURE = "live camera capture (QR code, photo or preview), nothing to play back";
const PROBE = "never shown: read for a frame, a size, a length or an effect";
const SLIDES = "media inside a slide, drawn by the slide renderer";

const ALLOWED: Readonly<Record<string, readonly [number, string]>> = {
    "apps/web/src/components/media-player.tsx": [2, "the player itself"],
    "apps/web/src/components/frame-preview.tsx": [1, "the player's preview still"],
    "apps/extension/src/entrypoints/scan/main.tsx": [1, LIVE_CAPTURE],
    "apps/hospitality/src/screens/product-search.tsx": [1, LIVE_CAPTURE],
    "apps/hospitality/src/screens/stock-shared.tsx": [1, LIVE_CAPTURE],
    "apps/translate/src/screens/camera-mode.tsx": [1, LIVE_CAPTURE],
    "apps/web/src/app/(app)/account/devices/devices-view.tsx": [1, LIVE_CAPTURE],
    "apps/web/src/app/(app)/account/scan/scan-view.tsx": [1, LIVE_CAPTURE],
    "apps/web/src/components/file-picker/camera-capture.tsx": [1, LIVE_CAPTURE],
    "apps/web/src/components/qr-scan-dialog.tsx": [1, LIVE_CAPTURE],
    "apps/places/src/screens/camera-tile.tsx": [
        1,
        "live wall: muted, no controls, fed by hand (MSE) and swapped between transports"
    ],
    "apps/places/src/screens/camera-viewer.tsx": [
        1,
        "live viewer with its own controls, fed by hand (MSE) and swapped between transports"
    ],
    "apps/web/src/app/(app)/chat/call-room.tsx": [1, "a call's live tile"],
    "apps/web/src/app/(app)/chat/call-stage-layout.tsx": [1, "a call's live tile on the stage"],
    "apps/web/src/app/tv-show/tv-show-view.tsx": [
        3,
        "full screen on a TV, driven by the remote with no pointer: a file, and a shared screen's live video and sound"
    ],
    "apps/web/src/app/tv-show/meeting-view.tsx": [
        2,
        "a meeting-room call on a TV: live tiles and their sound"
    ],
    "apps/web/src/app/(app)/chat/call-audio.tsx": [1, "a call's sound"],
    "apps/web/src/lib/polar/realtime-link.ts": [1, "a live voice conversation's sound"],
    "apps/web/src/lib/polar/gpt-live-link.ts": [1, "a live voice conversation's sound"],
    "apps/web/src/lib/polar/call-vision.ts": [1, PROBE],
    "apps/web/src/components/polar/voice-stage.tsx": [1, LIVE_CAPTURE],
    "apps/web/src/app/(app)/year/slides.tsx": [
        1,
        "a music preview behind the year in review slide, a sound with no player"
    ],
    "apps/web/src/app/(app)/chat/voice-note.tsx": [
        1,
        "behind the voice message's own waveform player"
    ],
    "apps/web/src/app/(app)/chat/media-editor.tsx": [1, "a thumbnail in the strip"],
    "apps/web/src/app/(app)/drive/entry-thumbnail.tsx": [1, PROBE],
    "apps/web/src/app/(app)/chat/video-poster.ts": [1, PROBE],
    "apps/web/src/app/(app)/chat/media-measure.ts": [1, PROBE],
    "apps/web/src/app/(app)/chat/call-recorder.ts": [1, PROBE],
    "apps/web/src/app/(app)/chat/call-stream-audio.ts": [
        1,
        "the picture-in-picture window of a live call"
    ],
    "apps/web/src/app/(app)/chat/camera-filter.ts": [1, PROBE],
    "apps/web/src/app/(app)/chat/clip-recorder.ts": [1, PROBE],
    "apps/places/src/lib/player.ts": [1, PROBE],
    "apps/places/src/screens/guest/guest-camera-view.tsx": [1, PROBE],
    "apps/places/src/screens/panels/panel-wall.tsx": [1, "keeps a wall tablet awake"],
    "apps/translate/src/screens/audio-mode.tsx": [1, PROBE],
    "packages/genoffice-slides/src/renderer/App.tsx": [2, SLIDES],
    "packages/genoffice-slides/src/renderer/components/SlideShowView.tsx": [2, SLIDES],
    "packages/ui/src/image-viewer/image-viewer.tsx": [
        1,
        "for a host with no player of its own (the public site); the dashboard passes Polaris's"
    ]
};

const ELEMENT = /<(?:video|audio)(?=[\s/>]|$)|createElement\(\s*["'](?:video|audio)["']/gm;

/** Comments name the elements all the time; only code counts. */
function code(source: string): string {
    return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

function* sources(directory: string): Generator<string> {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
        const path = join(directory, entry.name);
        if (entry.isDirectory()) {
            if (entry.name !== "node_modules") yield* sources(path);
        } else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) yield path;
    }
}

function found(): Map<string, number> {
    const counts = new Map<string, number>();
    for (const workspace of ["apps", "packages"]) {
        for (const name of readdirSync(join(ROOT, workspace))) {
            const src = join(ROOT, workspace, name, "src");
            if (!statSync(src, { throwIfNoEntry: false })?.isDirectory()) continue;
            for (const file of sources(src)) {
                const count = code(readFileSync(file, "utf8")).match(ELEMENT)?.length ?? 0;
                if (count > 0) counts.set(relative(ROOT, file).replaceAll("\\", "/"), count);
            }
        }
    }
    return counts;
}

describe("raw media elements", () => {
    it("are only the ones listed here, each with its reason", () => {
        const counts = Object.fromEntries(found());
        const listed = Object.fromEntries(
            Object.entries(ALLOWED).map(([file, [count]]) => [file, count])
        );
        // A new one here: use `MediaPlayer` (apps: `hostUi.mediaPlayer`), or list
        // it above with why it is not a player.
        expect(counts).toEqual(listed);
    });

    it("hands the dashboard's player to every picture viewer that shows a video", () => {
        const wrapper = readFileSync(
            join(ROOT, "apps/web/src/components/image-viewer.tsx"),
            "utf8"
        );
        expect(wrapper).toContain("videoPlayer={");
    });
});
