// @vitest-environment jsdom
/**
 * The HUD the player arranges: what is read back from storage, and that a part never leaves the window.
 */

import { describe, expect, it } from "vitest";

import * as layout from "../../../arcade/engine/shooter/ui/hud-layout.js";

describe("the saved HUD", () => {
    it("keeps known parts at sane places and drops the rest", () => {
        const raw = JSON.stringify({ minimap: { x: -0.5, y: 0.2 }, health: { x: 9, y: 0 }, other: { x: 0, y: 0 } });
        expect(layout.readLayout(raw)).toEqual({ minimap: { x: -0.5, y: 0.2 } });
        expect(layout.readLayout("not json")).toEqual({});
        expect(layout.readLayout(null)).toEqual({});
    });

    it("is pulled back inside the window", () => {
        expect(layout.backInside({ left: -10, top: 20, right: 90, bottom: 620 }, 800, 600)).toEqual({ x: 10, y: -20 });
        expect(layout.backInside({ left: 10, top: 10, right: 20, bottom: 20 }, 800, 600)).toEqual({ x: 0, y: 0 });
    });
});
