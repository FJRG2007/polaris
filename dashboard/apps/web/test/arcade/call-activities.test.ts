/**
 * Every game of the library can be played in a call: each one is offered, and a
 * live game sits the whole call in one room.
 */

import { afterEach, describe, expect, it } from "vitest";
import { GAMES } from "../../../arcade/src/games/registry";
import { closeAllRooms } from "../../../arcade/src/lib/live/rooms";
import { resetMatches } from "../../../arcade/src/lib/party/match-store";
import { arcadeExtension } from "../../../arcade/src/lib/arcade-extension";
import { resetCallRooms } from "../../../arcade/src/lib/party/call-matches";

const ada = { id: "user-ada", name: "Ada", locale: "en-US" };
const alan = { id: "user-alan", name: "Alan", locale: "en-US" };

afterEach(() => {
    closeAllRooms();
    resetMatches();
    resetCallRooms();
});

describe("the games a call can play", () => {
    it("are all of the library's multiplayer games", async () => {
        const offered = await arcadeExtension.callActivities!("en-US");
        expect(offered.map((game) => game.id)).toEqual(
            GAMES.filter((game) => game.multiplayer).map((game) => game.id)
        );
    });

    it.each(["tidepool", "firefly-maze", "ribbon-run", "quiz"])(
        "sits everybody in the same %s",
        async (game) => {
            const key = `call:m1:${game}`;
            const first = await arcadeExtension.callPartySeat!(key, game, ada);
            const second = await arcadeExtension.callPartySeat!(key, game, alan);
            if ("refused" in first || "refused" in second) throw new Error("refused");
            expect(second.code).toBe(first.code);
            expect(second.token).not.toBe(first.token);
        }
    );
});
