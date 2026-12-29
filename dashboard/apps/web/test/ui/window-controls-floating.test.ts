/**
 * Nothing placed by hand may open under the desktop app's window buttons (the
 * buttons are drawn over the page, above any z-index). Radix content is held to
 * it in `packages/ui/test/window-controls-poppers.test.tsx` and full-window
 * surfaces in `window-controls-band.test.ts`; this covers the rest: code that
 * measures an element and the window itself, and Floating UI outside Radix.
 */

import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";

const dashboard = path.resolve(__dirname, "../../../..");

function sources(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
        const full = path.join(dir, name);
        if (name === "node_modules") return [];
        if (statSync(full).isDirectory()) return sources(full);
        return /\.tsx?$/.test(name) && !/\.test\./.test(name) ? [full] : [];
    });
}

const files = ["apps", "packages/ui"]
    .flatMap((root) => (root === "apps" ? readdirSync(path.join(dashboard, root)).map((app) => `apps/${app}`) : [root]))
    .map((root) => path.join(dashboard, root, "src"))
    .filter((dir) => statSync(dir, { throwIfNoEntry: false })?.isDirectory())
    .flatMap(sources)
    .map((file) => ({ name: path.relative(dashboard, file).replace(/\\/g, "/"), text: readFileSync(file, "utf8") }));

/** Never drawn inside the desktop app's dashboard window. */
const ELSEWHERE = /^apps\/(extension|site)\//;

/** Nothing of theirs floats by its own reckoning: they size content in the
 *  page's flow, follow the pointer, or place through a function held below. */
const NOT_FLOATING = [
    "apps/web/src/app/(app)/chat/person-card.tsx",
    "apps/web/src/app/(app)/year/story-player.tsx",
    "packages/ui/src/image-viewer/flight.ts",
    "apps/web/src/app/(app)/analytics/replay-player.tsx",
    "apps/web/src/app/(app)/drive/viewer/pptx-view.tsx",
    "apps/web/src/app/(public)/reveal.tsx",
    "packages/ui/src/lib/sheet-swipe.ts",
    // Sizes the rows drawn in a scrolled page; nothing floats.
    "apps/places/src/screens/devices/virtual-card-grid.tsx"
];

describe("hand-placed floating layers", () => {
    it("take the window buttons' band as the top of the window", () => {
        const missed = files.filter(
            ({ name, text }) =>
                !ELSEWHERE.test(name) &&
                !NOT_FLOATING.includes(name) &&
                text.includes("getBoundingClientRect") &&
                /\b(innerHeight|view\.height|viewport\.height)\b/.test(text) &&
                !text.includes("windowControlsHeight")
        );
        expect(missed.map((file) => file.name)).toEqual([]);
    });

    it("include the person card, which is placed from numbers alone", () => {
        const card = files.find((file) => file.name.endsWith("chat/card-placement.ts"));
        expect(card?.text).toContain("windowControlsHeight()");
    });

    it("keep Floating UI popups out of the band", () => {
        const bubbles = files.filter(({ text }) => text.includes("<BubbleMenu") || text.includes("<FloatingMenu"));
        expect(bubbles.filter(({ text }) => !text.includes("clearOfWindowControls(")).map((file) => file.name)).toEqual([]);
        const lists = files.filter(({ text }) => text.includes("mountPopup(props.mount"));
        expect(lists.length).toBeGreaterThan(0);
        expect(lists.filter(({ text }) => !text.includes("[belowWindowControls]")).map((file) => file.name)).toEqual([]);
    });
});
