/**
 * react-konva refuses to load under a React minor older than its own, and the
 * App Router does not run the React in package.json: it runs the copy Next
 * ships with. A react-konva ahead of that copy breaks every slide view with
 * "react-konva requires React 19.3 or later" (BUG-0441).
 */

import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);

function minorOf(version: string): [number, number] {
    const [major, minor] = version.split(".").map(Number);
    return [major ?? 0, minor ?? 0];
}

describe("react-konva", () => {
    it("is not ahead of the React the App Router runs", () => {
        const next = require("next/dist/compiled/react") as { version: string };
        // The slides package does not export its package.json, so react-konva
        // is resolved from its folder, where it is installed for it.
        const slides = new URL("../../../../packages/genoffice-slides/package.json", import.meta.url);
        const konva = createRequire(slides)("react-konva/package.json") as { version: string };
        const [reactMajor, reactMinor] = minorOf(next.version);
        const [konvaMajor, konvaMinor] = minorOf(konva.version);
        expect(konvaMajor).toBe(reactMajor);
        expect(konvaMinor).toBeLessThanOrEqual(reactMinor);
    });
});
