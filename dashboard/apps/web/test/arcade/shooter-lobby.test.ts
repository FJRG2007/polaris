// The match screen's party: the player stands in the middle, and readiness is said to the others and heard from them.
import { describe, expect, it, vi } from "vitest";
import { standAt } from "../../../arcade/engine/shooter/ui/lobby-scene.js";
import { readEvent } from "../../../arcade/engine/shooter/net/protocol.js";
import { SharedWorld } from "../../../arcade/engine/shooter/net/shared-world.js";

describe("the lobby's party", () => {
    it("puts the player in the middle and the others to either side", () => {
        expect(standAt(0)).toMatchObject({ x: -0, z: -0 });
        expect(standAt(1).x).toBeGreaterThan(0);
        expect(standAt(2).x).toBeLessThan(0);
    });

    it("shows who is ready", () => {
        const send = vi.fn();
        const world = new SharedWorld({ shooter: {}, controller: {}, lead: () => false, self: () => ({ id: "me" }), send });
        world.active = true;
        world.peers = new Map([["b", { id: "b", name: "Bea" }]]);
        world.onEvent("b", false, { t: "ready", on: true });
        expect(world.party("You")[1]).toMatchObject({ name: "Bea", ready: true });
        expect(readEvent({ t: "ready", on: "yes" }, false)).toBeNull();
    });
});
