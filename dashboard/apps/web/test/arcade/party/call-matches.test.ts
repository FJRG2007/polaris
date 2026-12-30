/**
 * Party games in a call: everybody who plays sits in the same match of that
 * call, coming back is the same seat, and another call or game is another match.
 */

import { beforeEach, describe, expect, it } from "vitest";
import { matchInfo, resetMatches } from "../../../../arcade/src/lib/party/match-store";
import { callSeat, resetCallRooms } from "../../../../arcade/src/lib/party/call-matches";

const ana = { id: "user-ana", name: "Ana" };
const bea = { id: "user-bea", name: "Bea" };
const cris = { id: "user-cris", name: "Cris" };

const seated = (seat: ReturnType<typeof callSeat>) => {
    if ("refused" in seat) throw new Error(`refused: ${seat.refused}`);
    return seat;
};

beforeEach(() => {
    resetMatches();
    resetCallRooms();
});

describe("a party game in a call", () => {
    it("puts everybody in the call in the same match", () => {
        const first = seated(callSeat("call:m1:four-in-a-row", "four", ana));
        const second = seated(callSeat("call:m1:four-in-a-row", "four", bea));
        expect(second.code).toBe(first.code);
        expect(second.token).not.toBe(first.token);
        expect(matchInfo(first.code)?.kind).toBe("four");
    });

    it("gives somebody coming back the seat they had", () => {
        const first = seated(callSeat("call:m1:checkers", "checkers", ana));
        expect(seated(callSeat("call:m1:checkers", "checkers", ana))).toEqual(first);
    });

    it("plays another call, or another game, in a match of its own", () => {
        const one = seated(callSeat("call:m1:gomoku", "gomoku", ana));
        expect(seated(callSeat("call:m2:gomoku", "gomoku", ana)).code).not.toBe(one.code);
        expect(seated(callSeat("call:m1:reversi", "reversi", ana)).code).not.toBe(one.code);
    });

    it("tells two people with one name apart instead of refusing the second", () => {
        seated(callSeat("call:m1:three-in-a-row", "three", ana));
        const twin = { id: "user-ana-2", name: "Ana" };
        expect("token" in callSeat("call:m1:three-in-a-row", "three", twin)).toBe(true);
    });

    it("says the match is full past its seats", () => {
        seated(callSeat("call:m1:mancala", "mancala", ana));
        seated(callSeat("call:m1:mancala", "mancala", bea));
        expect(callSeat("call:m1:mancala", "mancala", cris)).toEqual({ refused: "full" });
    });

    it("opens a new match once the old one is gone", () => {
        const old = seated(callSeat("call:m1:dots-and-boxes", "dots", ana));
        resetMatches();
        const next = seated(callSeat("call:m1:dots-and-boxes", "dots", bea));
        expect(next.code).not.toBe(old.code);
    });
});
