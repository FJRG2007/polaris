// @vitest-environment jsdom
/**
 * Passers-by take damage from every weapon and die, and in a session the host's
 * word on them, and on the weapon somebody holds, is everybody's.
 */

import { describe, expect, it, vi } from "vitest";
import { createPedestrianSystem } from "../../../arcade/game/new-york/engine/pedestrian-system.js";
import { CIVILIAN_HEALTH } from "../../../arcade/engine/shooter/combat/civilians.js";
import { resolveShot } from "../../../arcade/engine/shooter/combat/hit-resolution.js";
import { readEvent } from "../../../arcade/engine/shooter/net/protocol.js";
import { SharedWorld } from "../../../arcade/engine/shooter/net/shared-world.js";

// The city data is fetched from the page; a crowd with no streets needs none of it.
vi.mock("../../../arcade/game/new-york/engine/city-config.js", () => ({ blockAt: () => null }));

const me = { x: 0, y: 0, z: 0 };

function crowd(car: object = { active: false }) {
    const system = createPedestrianSystem({ nodes: [] }, {
        player: car, nearEdges: [], nearSignals: [], mayCross: () => true, walkOn: () => true,
        visible: () => true, nearView: () => false
    });
    const person = system.peds[3];
    Object.assign(person, { placed: true, loose: true, node: null, x: 0, z: 10, health: CIVILIAN_HEALTH });
    return { system, person };
}

const step = (system: ReturnType<typeof crowd>["system"], mode = "person") => system.update(0.05, 1, 0, 0, false, false, mode);

describe("a passer-by", () => {
    it("is struck by a round, hurt, and dies", () => {
        const { system, person } = crowd();
        const targets = system.targets(me, 90);
        const hit = resolveShot({ x: 0, y: targets[0].parts[1].y, z: 0 }, { x: 0, y: 0, z: 1 }, 90, [], targets);
        expect(hit.target.person).toBe(person);
        expect(system.hurt(person, 40, me)).toBe(false);
        expect(person.health).toBe(CIVILIAN_HEALTH - 40);
        expect(system.hurt(person, CIVILIAN_HEALTH, me)).toBe(true);
        expect(person.struck).toBeTruthy();
        expect(system.targets(me, 90)).toHaveLength(0);
    });

    it("takes a fist, on their feet or on the ground", () => {
        const { system, person } = crowd();
        person.z = 1;
        system.punch(me, { x: 0, z: 1 }, 20, true);
        system.punch(me, { x: 0, z: 1 }, 20, false);
        expect(person.health).toBe(CIVILIAN_HEALTH - 40);
    });

    it("goes down to a car", () => {
        const onRam = vi.fn();
        const { system, person } = crowd({
            active: true, x: 0, z: 8, fx: 0, fz: 1, vx: 0, vz: 12, halfW: 0.9, halfL: 2.2, entity: { position: { y: 0 } }
        });
        system.onRam = onRam;
        step(system, "car");
        expect(person.struck).toBeTruthy();
        expect(onRam).toHaveBeenCalledOnce();
    });
});

describe("a passer-by shared by a session", () => {
    it("is hurt on the host, which everybody then sees", () => {
        const host = crowd(), follower = crowd();
        const sent: object[] = [];
        follower.system.forward = (i: number, x: number, z: number, dmg: number, ram: boolean) => {
            sent.push({ t: "npchit", i, x, z, dmg, ram });
            return true;
        };
        expect(follower.system.hurt(follower.person, 200, me)).toBe(false);
        expect(follower.person.health).toBe(CIVILIAN_HEALTH);

        const shooter = { civilians: host.system, heat: vi.fn(), time: 1 };
        const world = new SharedWorld({ shooter, controller: { world: { vehicles: {} } }, lead: () => true, self: () => ({ id: "h" }), send: () => {} });
        world.active = true;
        world.peers = new Map([["b", { id: "b", x: 0, z: 0 }]]);
        world.onEvent("b", false, sent[0]);
        expect(host.person.struck).toBeTruthy();
        expect(shooter.heat).toHaveBeenCalledWith("takedown", "b");

        follower.system.mirror(host.system.report());
        expect(follower.person.struck).toBeTruthy();
        expect(follower.person.health).toBe(0);
        // Gone from the host's report, gone here
        follower.system.mirror([]);
        expect(follower.person.placed).toBe(false);
    });
});

describe("the weapon another player holds", () => {
    it("is the one their game says, with its reload", () => {
        const shooter = { time: 5, weapons: { shotgun: { model: "shotgun", reload: 2 } } };
        const world = new SharedWorld({ shooter, controller: { world: { vehicles: {} } }, lead: () => false, self: () => ({ id: "a" }), send: () => {} });
        world.active = true;
        world.peers = new Map([["b", { id: "b", x: 0, z: 0 }]]);
        expect(world.held("b")).toBeNull();
        world.onEvent("b", false, { t: "held", w: "shotgun", reload: true });
        expect(world.held("b")).toMatchObject({ model: "shotgun", reload: 0 });
        world.onEvent("b", false, { t: "held", w: null, reload: false });
        expect(world.held("b")).toMatchObject({ model: null });
    });
});

describe("a follower's hit on a bot", () => {
    it("reaches the host as it is sent", () => {
        const sent: object[] = [];
        const world = new SharedWorld({ shooter: {}, controller: { world: { vehicles: {} } }, send: (e: object) => sent.push(e) });
        world.botHit({ id: 4 }, 20, "pistol");
        expect(readEvent(sent[0], false)).toEqual(sent[0]);
    });
});
