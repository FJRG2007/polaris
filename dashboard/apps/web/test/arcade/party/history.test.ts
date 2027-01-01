/** The round's history: one line a step, and nothing hidden in it. */

import { describe, expect, it } from "vitest";
import * as engine from "../../../../arcade/src/lib/party/engine";

const NOW = 1_000_000;
const as = (playerId: string) => ({ host: false, playerId });

const seated = (kind: "goose" | "three") => {
    let match = engine.createMatch(kind);
    for (const id of ["0", "1"]) match = engine.joinMatch(match, { id, name: `P${id}` }, NOW)!;
    return match;
};

describe("the history", () => {
    it("writes down a throw", () => {
        const next = engine.act(seated("goose"), as("0"), { type: "roll" }, NOW, () => 0)!;
        expect(next.history[0]).toMatchObject({ n: 1, seat: 0, key: "roll" });
    });

    it("writes down a move, and starts again with a new round", () => {
        let match = seated("three");
        for (const [seat, move] of [[0, 0], [1, 3], [0, 1], [1, 4], [0, 2]] as const)
            match = engine.act(match, as(String(seat)), { type: "move", move }, NOW)!;
        expect(match.history).toHaveLength(5);
        expect(match.history[1]).toMatchObject({ seat: 1, key: "square", values: { number: 4 } });
        expect(engine.act(match, as("0"), { type: "rematch" }, NOW)!.history).toEqual([]);
    });
});
