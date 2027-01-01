import { describe, expect, it } from "vitest";
import { HOME, trail, withPawn } from "../../../../arcade/src/lib/party/race/track";
import { encodeMove, type RaceState } from "../../../../arcade/src/lib/party/race/types";
import { parchis, ringSquare, GOAL } from "../../../../arcade/src/lib/party/race/parchis";
import { raceDefaults } from "../../../../arcade/src/lib/party/race/rules";
import { parseRules } from "../../../../arcade/src/lib/party/house-rules";

const rules = (more: Record<string, string | boolean> = {}) =>
    parseRules("parchis", { players: "2", ...more })!;

/** Two players with pawns already placed, as progress along each one's way. */
function board(first: number[] = [], second: number[] = []): RaceState {
    let state = parchis.start(2, 0);
    let pawns = state.pawns;
    for (const [seat, own] of [first, second].entries())
        for (const [pawn, at] of own.entries()) pawns = withPawn(pawns, seat, pawn, at);
    state = { ...state, pawns };
    return state;
}

const throwing = (state: RaceState, faces: number[], house = rules()) =>
    parchis.roll(state, faces, house);

/** The second player's progress standing on a ring square. */
const theirs = (square: number) => (square - 39 + 68) % 68;

describe("the track", () => {
    it("refuses or bounces a throw past the end", () => {
        expect(trail(60, 5, 63, "refuse")).toBeNull();
        expect(trail(61, 4, 63, "bounce")).toEqual([61, 62, 63, 62, 61]);
        expect(trail(1, 2, 63, "refuse")).toEqual([1, 2, 3]);
    });

    it("puts two players on opposite starts", () => {
        expect(ringSquare(2, 0, 0)).toBe(5);
        expect(ringSquare(2, 1, 0)).toBe(39);
        expect(ringSquare(4, 1, 0)).toBe(22);
        expect(ringSquare(4, 0, 63)).toBe(68);
        expect(ringSquare(4, 0, 64)).toBeNull();
    });
});

describe("leaving home", () => {
    it("takes a five, and only a five", () => {
        const stuck = throwing(board(), [4]);
        expect(stuck.turn).toBe(1);
        expect(stuck.events).toContain("stuck");
        const out = throwing(board(), [5]);
        expect(parchis.moves(out, rules())).toEqual([encodeMove(0, 5)]);
        const left = parchis.apply(out, encodeMove(0, 5), rules());
        expect(left.pawns[0]).toEqual([0, HOME, HOME, HOME]);
        expect(left.turn).toBe(1);
    });

    it("has to be done with a five where it can", () => {
        const state = throwing(board([10]), [5]);
        expect(parchis.moves(state, rules())).toEqual([encodeMove(1, 5)]);
    });

    it("takes a six too where the house says so", () => {
        const house = rules({ leave: "fiveOrSix" });
        expect(parchis.moves(throwing(board(), [6], house), house)).toEqual([encodeMove(0, 6)]);
        expect(throwing(board(), [6]).pawns[0]![0]).toBe(HOME);
    });

    it("counts the sum of two dice", () => {
        const house = rules({ dice: "two" });
        const state = throwing(board(), [2, 3], house);
        expect(parchis.moves(state, house)).toEqual([encodeMove(0, 5)]);
        expect(parchis.apply(state, encodeMove(0, 5), house).turn).toBe(1);
    });

    it("sends a visitor home from a full start", () => {
        const state = throwing(board([0], [theirs(5)]), [5]);
        const next = parchis.apply(state, encodeMove(1, 5), rules());
        expect(next.pawns[1]![0]).toBe(HOME);
        expect(next.bonus).toEqual([20]);
    });

    it("is blocked by a barrier of its own", () => {
        const state = throwing(board([0, 0]), [5]);
        expect(parchis.moves(state, rules()).every((move) => move % 32 === 5)).toBe(true);
        expect(parchis.moves(state, rules())).not.toContain(encodeMove(2, 5));
    });
});

describe("captures, safe squares and barriers", () => {
    it("sends a rival home and pays 20", () => {
        const state = throwing(board([3], [theirs(10)]), [2]);
        const next = parchis.apply(state, encodeMove(0, 2), rules());
        expect(next.pawns[1]![0]).toBe(HOME);
        expect(next.events).toContain("capture");
        expect(next.bonus).toEqual([20]);
        expect(next.turn).toBe(0);
        const paid = parchis.apply(next, encodeMove(0, 20), rules());
        expect(paid.pawns[0]![0]).toBe(25);
        expect(paid.turn).toBe(1);
    });

    it("pays nothing where the house says so", () => {
        const house = rules({ captureBonus: false });
        const state = throwing(board([3], [theirs(10)]), [2], house);
        const next = parchis.apply(state, encodeMove(0, 2), house);
        expect(next.bonus).toEqual([]);
        expect(next.turn).toBe(1);
    });

    it("shares a safe square", () => {
        const state = throwing(board([5], [theirs(12)]), [2]);
        const next = parchis.apply(state, encodeMove(0, 2), rules());
        expect(next.pawns[1]![0]).toBe(theirs(12));
        expect(next.events).not.toContain("capture");
    });

    it("lets nothing past two pawns of one color", () => {
        const house = rules();
        const blocked = throwing(board([3], [theirs(10), theirs(10)]), [3]);
        expect(blocked.turn).toBe(1);
        const open = rules({ barriers: false });
        const passing = throwing(board([3], [theirs(10), theirs(10)]), [3], open);
        expect(parchis.moves(passing, open)).toEqual([encodeMove(0, 3)]);
        expect(house.barriers).toBe(true);
    });

    it("makes a six open its own barrier", () => {
        const state = throwing(board([10, 10, 30]), [6]);
        expect(parchis.moves(state, rules()).map((move) => Math.floor(move / 32))).toEqual([0, 1]);
    });
});

describe("sixes", () => {
    it("throws again, and counts twelve with everybody out", () => {
        const state = throwing(board([10]), [6]);
        const next = parchis.apply(state, encodeMove(0, 6), rules());
        expect(next.turn).toBe(0);
        expect(next.step).toBe("roll");
        const all = throwing(board([10, 20, 30, 40]), [6]);
        expect(all.pending).toEqual([12]);
    });

    it("sends the last pawn home on the third", () => {
        const state = { ...board([10]), streak: 2, last: { seat: 0, pawn: 0 } };
        const next = throwing(state, [6]);
        expect(next.pawns[0]![0]).toBe(HOME);
        expect(next.turn).toBe(1);
        expect(next.events).toContain("penalty");
        const forgiven = throwing(state, [6], rules({ threeSixes: false }));
        expect(forgiven.pawns[0]![0]).toBe(10);
    });

    it("spares a pawn up its own stretch", () => {
        const state = { ...board([66]), streak: 2, last: { seat: 0, pawn: 0 } };
        expect(throwing(state, [6]).pawns[0]![0]).toBe(66);
    });
});

describe("the goal", () => {
    it("takes the exact number and pays 10", () => {
        const short = throwing(board([69]), [4]);
        expect(short.turn).toBe(1);
        const state = throwing(board([69, 10]), [2]);
        const next = parchis.apply(state, encodeMove(0, 2), rules());
        expect(next.pawns[0]![0]).toBe(GOAL);
        expect(next.bonus).toEqual([10]);
    });

    it("wins with the fourth pawn", () => {
        const state = throwing(board([GOAL, GOAL, GOAL, 70]), [1]);
        const next = parchis.apply(state, encodeMove(3, 1), rules());
        expect(next.winner).toBe(0);
        expect(parchis.moves(next, rules())).toEqual([]);
    });
});

describe("house rules", () => {
    it("fill in what is left out and refuse what is not offered", () => {
        expect(raceDefaults("parchis")).toMatchObject({ players: "4", dice: "one", barriers: true });
        expect(parseRules("parchis", { players: "9" })).toBeNull();
        expect(parseRules("parchis", { wrapAround: true })).toBeNull();
    });
});
