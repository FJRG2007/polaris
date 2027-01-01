/** The words' and questions' language, chosen apart from the interface's. */

import { describe, expect, it } from "vitest";
import * as engine from "../../../../arcade/src/lib/party/engine";

const HOST = { host: true, playerId: null };

describe("the language of a word game", () => {
    it("is the host's to change before the game", () => {
        const match = engine.createMatch("word", { locale: "en-US" });
        const next = engine.act(match, HOST, { type: "language", language: "es" }, 0)!;
        expect(engine.viewFor(next, HOST, 0).language).toBe("es");
    });

    it("is not offered where a game has no words", () => {
        const match = engine.createMatch("three");
        expect(engine.viewFor(match, HOST, 0).language).toBeNull();
        expect(engine.act(match, HOST, { type: "language", language: "es" }, 0)).toBeNull();
    });
});
