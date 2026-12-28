// @vitest-environment jsdom

/** The game kit's rules: what is remembered about sound, how a board is sized,
 *  and what a change in a match sounds like. */

import { beforeEach, describe, expect, it } from "vitest";
import * as engine from "../../../../arcade/src/lib/party/engine";
import { fitBoard } from "../../../../arcade/src/screens/kit/layout";
import * as audio from "../../../../arcade/src/screens/kit/audio-settings";
import { soundsFor } from "../../../../arcade/src/screens/kit/match-sounds";

beforeEach(() => {
    localStorage.clear();
    audio.resetAudio();
});

describe("sound settings", () => {
    it("keeps mute and volume across a reload", () => {
        audio.writeAudio({ muted: true, volume: 0.3 });
        audio.resetAudio();
        expect(audio.readAudio()).toEqual({ muted: true, volume: 0.3 });
    });

    it("falls back where what was stored cannot be used", () => {
        expect(audio.parseAudio("not json")).toEqual(audio.DEFAULT_AUDIO);
        expect(audio.parseAudio("null")).toEqual(audio.DEFAULT_AUDIO);
        expect(audio.parseAudio('{"muted":"yes","volume":7}')).toEqual({ muted: false, volume: 1 });
    });

    it("walks the volume steps and starts over", () => {
        expect(audio.nextVolume(0.3)).toBe(0.6);
        expect(audio.nextVolume(0.6)).toBe(1);
        expect(audio.nextVolume(1)).toBe(0.3);
    });
});

describe("fitting a board", () => {
    it("is held back by the shorter side", () => {
        expect(fitBoard({ width: 1920, height: 900 }, 1)).toEqual({ width: 900, height: 900 });
        expect(fitBoard({ width: 390, height: 700 }, 1)).toEqual({ width: 390, height: 390 });
        expect(fitBoard({ width: 700, height: 900 }, 7 / 7)).toEqual({ width: 700, height: 700 });
        expect(fitBoard({ width: 1400, height: 600 }, 2)).toEqual({ width: 1200, height: 600 });
        expect(fitBoard({ width: 0, height: 700 }, 1)).toEqual({ width: 0, height: 0 });
    });
});

describe("what a match sounds like", () => {
    const host = (id: string) => ({ host: true, playerId: id });
    const start = (kind: "three" | "four") => {
        let match = engine.createMatch(kind, {});
        for (const id of ["0", "1"]) match = engine.joinMatch(match, { id, name: id })!;
        return match;
    };
    const view = (match: engine.Match, id = "0") => engine.viewFor(match, host(id), 0);
    const play = (match: engine.Match, moves: number[]) =>
        moves.reduce(
            (held, move, turn) =>
                engine.act(held, host(String(turn % 2)), { type: "move", move }, 0)!,
            match
        );

    it("drops in four in a row and places in three in a row", () => {
        for (const [kind, sound] of [
            ["four", "drop"],
            ["three", "place"]
        ] as const) {
            const match = start(kind);
            expect(soundsFor(view(match), view(play(match, [0])))).toEqual([sound]);
        }
    });

    it("tells the winner from the loser", () => {
        const before = play(start("four"), [0, 1, 0, 1, 0, 1]);
        const after = engine.act(before, host("0"), { type: "move", move: 0 }, 0)!;
        expect(soundsFor(view(before), view(after))).toEqual(["drop", "win"]);
        expect(soundsFor(view(before, "1"), view(after, "1"))).toEqual(["drop", "lose"]);
        expect(soundsFor(view(before, "1"), view(after, "1"), true)).toEqual(["drop", "win"]);
    });

    it("is quiet where nothing changed", () => {
        const match = start("three");
        expect(soundsFor(view(match), view(match))).toEqual([]);
    });
});
