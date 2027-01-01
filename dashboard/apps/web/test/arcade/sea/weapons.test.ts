/** Ships that may not touch, each weapon's effect and count, and a computer
 *  that only ever makes moves the rules accept. */

import { describe, expect, it } from "vitest";
import * as sea from "../../../../arcade/src/lib/party/rules/sea";
import * as engine from "../../../../arcade/src/lib/party/engine";
import { defaultRules } from "../../../../arcade/src/lib/party/house-rules";
import { computerAction } from "../../../../arcade/src/lib/party/computer";
import { actionSchema, type Action } from "../../../../arcade/src/lib/party/schema";

/** These shots alternate, so a hit does not shoot again. */
const TURN_BY_TURN = { ...defaultRules("sea"), hitAgain: false };
const player = (id: string) => ({ host: false, playerId: id });
/** One ship every other row, from the left edge: lengths 5, 4, 3, 3, 2. */
const fleet: sea.Ship[] = sea.FLEET.map((length, row) => ({
    cell: row * 20,
    length,
    horizontal: true
}));

function placed(ids: [string, string] = ["a", "b"]) {
    let match = engine.createMatch("sea", { rules: TURN_BY_TURN });
    match = engine.joinMatch(match, { id: ids[0], name: "Ana" })!;
    match = engine.joinMatch(match, { id: ids[1], name: "Ben" })!;
    match = engine.act(match, player(ids[0]), { type: "place", ships: fleet }, 0)!;
    return engine.act(match, player(ids[1]), { type: "place", ships: fleet }, 0)!;
}

type Shoot = Omit<Extract<Action, { type: "shoot" }>, "type">;
const fire = (match: engine.Match, id: string, shot: Shoot) =>
    engine.act(match, player(id), { type: "shoot", ...shot }, 0);
/** Ana fires, then Ben answers with a plain shot at empty water. */
function turn(match: engine.Match, shot: Shoot) {
    const next = fire(match, "a", shot)!;
    return fire(next, "b", { cell: 99 - next.shots[1].length })!;
}

describe("ships may not touch", () => {
    const two = (cell: number) => [
        { cell: 0, length: 2, horizontal: true },
        { cell, length: 2, horizontal: true }
    ];

    it("refuses a neighbor by side or by corner", () => {
        expect(sea.fits(two(2))).toBe(false);
        expect(sea.fits(two(10))).toBe(false);
        expect(sea.fits(two(12))).toBe(false);
        expect(sea.fits(two(3))).toBe(true);
        expect(sea.fits(two(20))).toBe(true);
    });

    it("refuses a touching fleet on placement", () => {
        let match = engine.createMatch("sea", { rules: TURN_BY_TURN });
        match = engine.joinMatch(match, { id: "a", name: "Ana" })!;
        match = engine.joinMatch(match, { id: "b", name: "Ben" })!;
        const touching = fleet.map((ship, row) => ({ ...ship, cell: row * 10 }));
        expect(engine.act(match, player("a"), { type: "place", ships: touching }, 0)).toBeNull();
    });

    it("never deals one at random", () => {
        for (let round = 0; round < 200; round++) {
            const ships = sea.randomFleet();
            const cells = ships.map((ship) => sea.shipCells(ship)!);
            for (const [index, own] of cells.entries())
                for (const cell of own) {
                    const near = new Set(sea.area(cell, 1));
                    cells.forEach((other, at) => {
                        if (at !== index) expect(other.some((c) => near.has(c))).toBe(false);
                    });
                }
        }
    });
});

describe("weapons", () => {
    it("sonar tells only its owner, fires at nothing and runs out after two", () => {
        let match = turn(placed(), { cell: 11, weapon: "sonar" });
        match = turn(match, { cell: 88, weapon: "sonar" });
        expect(match.shots[0]).toEqual([]);
        expect(match.pings[0]).toEqual([
            { cell: 11, found: true },
            { cell: 88, found: false }
        ]);
        expect(engine.viewFor(match, player("a"), 0).sides![1].pings).toHaveLength(2);
        expect(engine.viewFor(match, player("b"), 0).sides![1].pings).toEqual([]);
        expect(fire(match, "a", { cell: 50, weapon: "sonar" })).toBeNull();
    });

    it("torpedo runs a line, stops at the first ship cell and works once", () => {
        const match = turn(placed(), { cell: 7, weapon: "torpedo", horizontal: false });
        // Column 7 is open water all the way down
        expect(match.shots[0]).toEqual([7, 17, 27, 37, 47, 57, 67, 77, 87, 97]);
        const row = fire(match, "a", { cell: 29, weapon: "torpedo", horizontal: true });
        expect(row).toBeNull();
        const first = fire(placed(), "a", { cell: 25, weapon: "torpedo", horizontal: true })!;
        expect(first.shots[0]).toEqual([20]);
        expect(first.strike).toMatchObject({ hit: true, sank: false });
        const down = fire(placed(), "a", { cell: 3, weapon: "torpedo", horizontal: false })!;
        expect(down.shots[0]).toEqual([3]);
    });

    it("cluster fires four fresh cells inside its 5x5 area", () => {
        const match = fire(placed(), "a", { cell: 55, weapon: "cluster" })!;
        expect(new Set(match.shots[0]).size).toBe(sea.CLUSTER_SHOTS);
        const reach = sea.area(55, 2);
        expect(match.shots[0].every((cell) => reach.includes(cell))).toBe(true);
        expect(match.arsenals[0].cluster).toBe(0);
    });

    it("bomb waits for two sunk ships, then clears 3x3 once", () => {
        let match = placed();
        expect(fire(match, "a", { cell: 55, weapon: "bomb" })).toBeNull();
        // The two-cell ship, then one of the three-cell ones
        for (const cell of [80, 81, 60, 61, 62]) match = turn(match, { cell });
        match = turn(match, { cell: 55, weapon: "bomb" });
        expect(match.shots[0].slice(5).sort()).toEqual(sea.area(55, 1).sort());
        expect(match.arsenals[0].bomb).toBe(0);
        expect(fire(match, "a", { cell: 8, weapon: "bomb" })).toBeNull();
    });

    it("refuses a move that would shoot nothing new, and keeps the use", () => {
        let match = placed();
        match = turn(match, { cell: 7, weapon: "torpedo", horizontal: false });
        expect(fire(match, "a", { cell: 7 })).toBeNull();
        expect(match.arsenals[0].cluster).toBe(1);
    });

    it("gives every round a fresh set", () => {
        let match = fire(placed(), "a", { cell: 55, weapon: "cluster" })!;
        match = { ...match, phase: "over" };
        match = engine.act(match, player("a"), { type: "rematch" }, 0)!;
        expect(match.arsenals[0]).toEqual(sea.ARSENAL);
        expect(match.strike).toBeNull();
    });

    it("validates the weapon a client names", () => {
        expect(actionSchema.safeParse({ type: "shoot", cell: 1 }).success).toBe(true);
        expect(actionSchema.safeParse({ type: "shoot", cell: 1, weapon: "nuke" }).success).toBe(
            false
        );
    });
});

describe("the computer at sea", () => {
    it("only makes moves the rules accept, specials included, to the end", () => {
        const used = new Set<string>();
        for (const level of ["easy", "hard"] as const)
            for (let game = 0; game < 30; game++) {
                let match = engine.createMatch("sea", { rules: TURN_BY_TURN });
                match = engine.joinMatch(match, { id: "0", name: "A" })!;
                match = engine.joinMatch(match, { id: "1", name: "B" })!;
                for (let moves = 0; match.phase !== "over"; moves++) {
                    expect(moves).toBeLessThan(250);
                    const seat = match.phase === "placing" ? (match.fleets[0] ? 1 : 0) : match.turn;
                    const action = computerAction(match, seat, level)!;
                    if (action.type === "shoot") used.add(action.weapon ?? "shot");
                    const next = engine.act(match, player(String(seat)), action, 0);
                    expect(next).not.toBeNull();
                    match = next!;
                }
            }
        expect([...used].sort()).toEqual([...sea.WEAPONS].sort());
    });
});
