// @vitest-environment jsdom
/** The kill feed keeps a few lines, each for a few seconds, and takes another player's word on going down. */

import { describe, expect, it, vi } from "vitest";
import { createKillFeed } from "../../../arcade/engine/shooter/ui/kill-feed.js";
import { SharedWorld } from "../../../arcade/engine/shooter/net/shared-world.js";

describe("the kill feed", () => {
    it("keeps five lines and lets each go", () => {
        const parent = document.createElement("div");
        const feed = createKillFeed(parent);
        for (let i = 0; i < 8; i++) feed.push(`line ${i}`, false, 1);
        expect(parent.firstElementChild!.children).toHaveLength(5);
        feed.update(20);
        expect(parent.firstElementChild!.children).toHaveLength(0);
    });

    it("hears from another player who took them down", () => {
        const showKill = vi.fn();
        const shooter = { time: 1, showKill, scored: vi.fn(), match: null };
        const world = new SharedWorld({
            shooter, controller: { world: { vehicles: {} } }, lead: () => false, self: () => ({ id: "a" }), send: () => {}
        });
        world.active = true;
        world.peers = new Map([["b", { id: "b", x: 0, z: 0 }]]);
        world.onEvent("b", false, { t: "down", by: "a", w: "shotgun", a: ["c"], out: false });
        expect(showKill).toHaveBeenCalledWith({ k: "a", v: "b", w: "shotgun", a: ["c"], out: false });
    });
});
