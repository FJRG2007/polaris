import { describe, expect, it } from "vitest";
import { seaShot } from "../../../../arcade/src/lib/party/ai";
import * as sea from "../../../../arcade/src/lib/party/rules/sea";
import * as engine from "../../../../arcade/src/lib/party/engine";
import { defaultRules } from "../../../../arcade/src/lib/party/house-rules";

const player = (id: string) => ({ host: false, playerId: id });
/** One ship every other row, from the left edge: none touches another. */
const fleet: sea.Ship[] = sea.FLEET.map((length, row) => ({
    cell: row * 20,
    length,
    horizontal: true
}));

function placed() {
    // Turn by turn: these shots alternate, so a hit does not shoot again
    let match = engine.createMatch("sea", { rules: { ...defaultRules("sea"), hitAgain: false } });
    match = engine.joinMatch(match, { id: "a", name: "Ana" })!;
    match = engine.joinMatch(match, { id: "b", name: "Ben" })!;
    match = engine.act(match, player("a"), { type: "place", ships: fleet }, 0)!;
    return engine.act(match, player("b"), { type: "place", ships: fleet }, 0)!;
}

describe("sea battle", () => {
    it("keeps a ship inside the sea", () => {
        expect(sea.shipCells({ cell: 8, length: 3, horizontal: true })).toBeNull();
        expect(sea.shipCells({ cell: 90, length: 2, horizontal: false })).toBeNull();
        expect(sea.shipCells({ cell: 7, length: 3, horizontal: true })).toEqual([7, 8, 9]);
    });

    it("accepts only the whole fleet with no ship over another", () => {
        expect(sea.validFleet(fleet)).toBe(true);
        expect(sea.validFleet(fleet.slice(1))).toBe(false);
        expect(sea.validFleet([...fleet.slice(0, 4), { ...fleet[4]!, cell: 0 }])).toBe(false);
        for (let round = 0; round < 50; round++)
            expect(sea.validFleet(sea.randomFleet())).toBe(true);
    });

    it("takes turns, refuses a repeated shot and ends when a fleet is sunk", () => {
        let match = placed();
        expect(match.phase).toBe("playing");
        expect(engine.act(match, player("b"), { type: "shoot", cell: 0 }, 0)).toBeNull();
        const targets = fleet.flatMap((ship) => sea.shipCells(ship)!);
        for (const [turn, cell] of targets.entries()) {
            match = engine.act(match, player("a"), { type: "shoot", cell }, 0)!;
            if (match.phase === "over") break;
            expect(engine.act(match, player("a"), { type: "shoot", cell: 50 }, 0)).toBeNull();
            match = engine.act(match, player("b"), { type: "shoot", cell: 99 - turn }, 0)!;
            expect(engine.act(match, player("a"), { type: "shoot", cell }, 0)).toBeNull();
        }
        expect(match.winner).toBe(0);
    });

    it("never shows the other side's ships before the end", () => {
        const match = placed();
        const mine = engine.viewFor(match, player("a"), 0);
        expect(mine.sides![0].ships).toEqual(fleet);
        expect(mine.sides![1].ships).toBeNull();
        const screen = engine.viewFor(match, { host: true, playerId: null }, 0);
        expect(screen.sides!.map((side) => side.ships)).toEqual([null, null]);
    });

    it("has a computer that finishes a fleet without shooting a cell twice", () => {
        for (const level of ["easy", "hard"] as const) {
            const shots: number[] = [];
            const target = sea.randomFleet();
            let report = sea.seaReport(target, shots);
            while (!report.allSunk) {
                const cell = seaShot(report.shots, report.sunk, level);
                expect(shots).not.toContain(cell);
                shots.push(cell);
                report = sea.seaReport(target, shots);
            }
            expect(shots.length).toBeLessThanOrEqual(100);
        }
    });
});
