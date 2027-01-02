/**
 * One world for everybody in a session: what is believed from another browser,
 * who may sit where, how each player sees a match, and that a thing on the
 * ground is taken once.
 */

import { describe, expect, it } from "vitest";
import { readEvent } from "../../../arcade/engine/shooter/net/protocol.js";
import {
    createHitGate, plausibleHit, score, seatHumans
} from "../../../arcade/engine/shooter/net/rules.js";
import { SharedWorld } from "../../../arcade/engine/shooter/net/shared-world.js";
import { VehicleTable } from "../../../arcade/engine/shooter/net/vehicle-table.js";
import { occupantPlan } from "../../../arcade/engine/shooter/vehicles/occupants.js";
import { createMatch, eliminate } from "../../../arcade/engine/shooter/modes/match.js";
import { readActivityMessage, readFrameEvent, takeEvent } from "../../src/lib/chat/call-activity";

const pistol = { damage: 34, rate: 4, range: 120, pellets: 1 };

describe("what another browser says", () => {
    it("is dropped when it does not fit or only the host may say it", () => {
        const taken = { t: "taken", id: "a:1", by: "b" };
        expect(readEvent(taken, true)).toEqual(taken);
        expect(readEvent(taken, false)).toBeNull();
        expect(readEvent({ t: "hit", to: "a", dmg: "9", w: "pistol" }, false)).toBeNull();
        expect(readEvent({ t: "nope" }, true)).toBeNull();
    });

    it("travels the call as a bounded world message", () => {
        const message = readFrameEvent("new-york", { t: "take", id: "a:1" });
        expect(readActivityMessage(message)).toEqual(message);
        expect(readFrameEvent("new-york", { t: "x", blob: "a".repeat(20_000) })).toBeNull();
        expect(readFrameEvent("new-york", "take")).toBeNull();
    });

    it("is paced per player", () => {
        const buckets = new Map();
        let passed = 0;
        for (let i = 0; i < 2000; i++) if (takeEvent(buckets, "a", 0)) passed++;
        expect(passed).toBe(500);
        expect(takeEvent(buckets, "a", 1000)).toBe(true);
    });
});

describe("hits between players", () => {
    it("need a weapon's range and damage", () => {
        const victim = { x: 0, z: 0 };
        const hit = (damage: number, x: number) => plausibleHit({ damage, weapon: pistol, from: { x, z: 0 }, victim });
        expect(hit(34, 50)).toBe(true);
        expect(hit(34, 500)).toBe(false);
        expect(hit(5000, 10)).toBe(false);
    });

    it("come no faster than the weapon fires", () => {
        const gate = createHitGate();
        let passed = 0;
        for (let i = 0; i < 50; i++) if (gate("a:pistol", pistol, 1)) passed++;
        expect(passed).toBe(4);
    });

    it("count once on the board", () => {
        const board = score(new Map(), "victim", "killer");
        expect(board.get("killer")).toEqual({ k: 1, d: 0 });
        expect(board.get("victim")).toEqual({ k: 0, d: 1 });
    });
});

describe("a match with other players", () => {
    it("shows each player as entrant 0 of team 0, and duos together", () => {
        const match = createMatch({ mode: "duos", difficulty: "normal" });
        const view = seatHumans(match.entrants, ["host", "friend"], 1);
        expect(match.entrants[0].human).toBe("friend");
        expect(match.entrants[1].human).toBe("host");
        expect(match.entrants[1].team).toBe(0);
        expect(view.id(view.id(5))).toBe(5);
    });

    it("goes on until one team is left", () => {
        const match = createMatch({ mode: "solo", difficulty: "normal" });
        match.shared = true;
        seatHumans(match.entrants, ["host", "friend"], 0);
        expect(eliminate(match, 0)).toBeNull();
        for (let id = 2; id < match.entrants.length; id++) eliminate(match, id);
        expect(match.result).toEqual({ won: false, place: match.entrants.length });
        expect(match.winner).toBe(1);
    });
});

describe("seats", () => {
    const board = (id: string) => ({ op: "board", id, mode: "helicopter", x: 1, y: 0, z: 2, heading: 0 });

    it("give the first the controls, the second the next seat and a third none", () => {
        const table = new VehicleTable(() => 2);
        table.apply("a", board("h"));
        table.apply("b", board("h"));
        table.apply("c", board("h"));
        expect(table.get("h").seats).toEqual(["a", "b"]);
    });

    it("never put one player in two vehicles, and can be switched once free", () => {
        const table = new VehicleTable(() => 2);
        table.apply("a", board("h"));
        table.apply("b", board("h"));
        table.apply("a", { ...board("h"), op: "leave", x: 9 });
        expect(table.get("h").x).toBe(9);
        table.apply("b", { ...board("h"), op: "switch" });
        expect(table.get("h").seats).toEqual(["b", null]);
        table.apply("b", board("other"));
        expect(table.get("h").seats).toEqual([null, null]);
    });
});

describe("a thing on the ground", () => {
    it("is handed out by the host once", () => {
        const sent: { t: string }[] = [];
        const pickups = [{ id: "host:1", x: 0, z: 0 }];
        const shooter = {
            time: 1,
            pickups,
            takeItem: (id: string) => {
                const i = pickups.findIndex((p) => p.id === id);
                if (i >= 0) pickups.splice(i, 1);
                return i >= 0;
            }
        };
        const world = new SharedWorld({
            shooter, controller: { world: { vehicles: {} } }, self: () => ({ id: "host", name: "Host" }),
            lead: () => true, send: (event: { t: string }) => sent.push(event)
        });
        world.active = true;
        world.peers = new Map([["b", { id: "b", x: 0, z: 0 }], ["c", { id: "c", x: 0, z: 0 }]]);
        world.onEvent("b", false, { t: "take", id: "host:1" });
        world.onEvent("c", false, { t: "take", id: "host:1" });
        expect(sent).toEqual([{ t: "taken", id: "host:1", by: "b" }]);
    });
});

describe("the people in a car", () => {
    it("fight if police, run or drive off if not, and go with a wreck", () => {
        expect(occupantPlan({ police: true, wrecked: false, roll: 0 }).action).toBe("fight");
        expect(occupantPlan({ police: false, wrecked: false, roll: 0.1 }).action).toBe("run");
        expect(occupantPlan({ police: false, wrecked: false, roll: 0.9 }).action).toBe("drive");
        expect(occupantPlan({ police: false, wrecked: false, roll: 0.95 }).action).toBe("fight");
        expect(occupantPlan({ police: true, wrecked: true, roll: 0 }).action).toBe("down");
    });
});
