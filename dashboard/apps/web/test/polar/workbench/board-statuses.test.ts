import { describe, expect, it } from "vitest";
import * as own from "@/lib/polar/board-statuses";

const status = (id: string) => ({ id, name: id, color: "blue", icon: "dot" }) as const;
const task = "0193a000-0000-7000-8000-000000000001";
const board = ["a", "b"].reduce(
    (now, id) => own.changedBoard(now, { op: "save", status: status(id) }),
    own.EMPTY_BOARD
);

describe("a person's own board statuses", () => {
    it("places a task, moves a column and forgets the placements of a deleted one", () => {
        const placed = own.changedBoard(board, { op: "place", sessionId: task, statusId: "a" });
        expect(placed.placed).toEqual({ [task]: "a" });
        const shifted = own.changedBoard(placed, { op: "shift", statusId: "b", way: -1 });
        expect(shifted.statuses.map((each) => each.id)).toEqual(["b", "a"]);
        expect(own.changedBoard(shifted, { op: "remove", statusId: "a" }).placed).toEqual({});
    });

    it("ignores a status it does not have, and reads a broken row as empty", () => {
        expect(own.changedBoard(board, { op: "place", sessionId: task, statusId: "z" })).toBe(board);
        expect(own.storedBoard({ statuses: 3 })).toEqual(own.EMPTY_BOARD);
    });
});
