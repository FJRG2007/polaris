// The police: only what somebody saw or heard counts, cars drive in along the roads, each star adds to them and they
// lose a player who gets out of sight.
import { describe, expect, it, vi } from "vitest";
import { HEARING, PoliceDispatch, SIGHT, findRoute, spawnNode, witnessed } from "../../../arcade/engine/shooter/modes/police.js";
import { createWanted, raiseWanted, stars } from "../../../arcade/engine/shooter/combat/combat-ai.js";
import { readEvent } from "../../../arcade/engine/shooter/net/protocol.js";

type Node = { x: number; z: number; out: { to: Node }[] };

/** A straight two-way road with a node every 20 m. */
function road(length = 600) {
    const nodes: Node[] = Array.from({ length: length / 20 + 1 }, (_, i) => ({ x: 0, z: i * 20, out: [] }));
    nodes.forEach((node, i) => {
        for (const next of [nodes[i - 1], nodes[i + 1]]) if (next) node.out.push({ to: next });
    });
    return nodes;
}

describe("witnesses", () => {
    const at = { x: 0, z: 0 };

    it("see a deed, or hear a shot from further off", () => {
        const near = [{ x: 0, z: SIGHT - 1 }];
        const far = [{ x: 0, z: HEARING - 1 }];
        expect(witnessed("hit", at, near, () => true)).toBe(true);
        expect(witnessed("hit", at, near, () => false)).toBe(false);
        expect(witnessed("shot", at, far, () => false)).toBe(true);
        expect(witnessed("takedown", at, far, () => true)).toBe(false);
        expect(witnessed("shot", at, [], () => true)).toBe(false);
    });
});

describe("the dispatch", () => {
    const nodes = road();
    const suspect = (heat: number) => {
        const wanted = createWanted();
        for (let i = 0; i < heat; i++) raiseWanted(wanted, "takedown");
        return { id: "me", x: 0, z: 0, heading: 0, wanted, alive: true, lastSeen: null };
    };
    const dispatch = () => new PoliceDispatch({ nodes: () => nodes, inView: () => false, stepOut: vi.fn(), gunner: vi.fn(), random: () => 0.5 });

    it("follows the road, and never starts where it can be seen or too near", () => {
        const route = findRoute(nodes, { x: 0, z: 400 }, { x: 0, z: 0 });
        expect(route[0]).toEqual({ x: 0, z: 400 });
        expect(route.at(-1)).toEqual({ x: 0, z: 0 });
        expect(spawnNode(nodes, { x: 0, z: 0 }, () => true)).toBeNull();
        expect(spawnNode(nodes, { x: 0, z: 0 }, () => false)!.z).toBeGreaterThanOrEqual(180);
    });

    it("sends a car that takes time to drive over and then lets its officers out", () => {
        const police = dispatch();
        const player = suspect(1);
        police.update(0.1, [player]);
        const car = police.units[0]!;
        expect(Math.hypot(car.x, car.z)).toBeGreaterThan(100);
        expect(police.deps.stepOut).not.toHaveBeenCalled();
        for (let i = 0; i < 400; i++) police.update(0.1, [player]);
        expect(police.deps.stepOut).toHaveBeenCalled();
        expect(police.units).toHaveLength(1);
    });

    it("sends more for every star, and a helicopter at five", () => {
        const most = (heat: number) => {
            const police = dispatch();
            const player = suspect(heat);
            for (let i = 0; i < 600; i++) police.update(0.1, [player]);
            return police.units;
        };
        expect(most(0)).toHaveLength(0);
        expect(most(3).length).toBeGreaterThan(most(1).length);
        expect(most(4).some((u) => u.kind === "tactical")).toBe(true);
        expect(most(5).some((u) => u.kind === "heli")).toBe(true);
        expect(stars(suspect(9).wanted)).toBe(5);
    });

    it("goes home once nobody is wanted", () => {
        const police = dispatch();
        const player = suspect(2);
        police.update(0.1, [player]);
        player.wanted.heat = 0;
        police.update(0.1, [player]);
        expect(police.units).toHaveLength(0);
    });

    it("is told to the others within the message's limits", () => {
        const state = { t: "state", n: 0, bots: [], cops: [[1, 0, 10, 10, 0, 0]], wanted: [["a", 210, 4]] };
        expect(readEvent(state, true)).toBeTruthy();
        expect(readEvent({ ...state, cops: [[1, 0]] }, true)).toBeNull();
    });
});
