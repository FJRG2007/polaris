/**
 * The computer in a match the server hosts, such as one on a TV: the host seats
 * it, a phone takes the other seat, and it plays its turns by itself.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as store from "../../../../arcade/src/lib/party/match-store";
import type { MatchView } from "../../../../arcade/src/lib/party/engine";
import { THINK_MS } from "../../../../arcade/src/lib/party/computer";

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
    store.resetMatches();
    vi.useRealTimers();
});

function hosted(kind: "three" | "sea") {
    const opened = store.openMatch({ kind, ownerId: "owner", quiz: null, guests: true, playAs: null })!;
    let view: MatchView | null = null;
    store.watchMatch(opened.code, opened.token, (event) => {
        if (event.type === "view") view = event.view;
    }, () => undefined);
    return { ...opened, view: () => view! };
}

const computer = { type: "computer" as const, level: "hard" as const, name: "Computer" };

describe("the computer in a hosted match", () => {
    it("takes the empty seat on the host's word only, and only once", () => {
        const match = hosted("three");
        const phone = store.joinByCode(match.code, "Ana");
        if (typeof phone === "string") throw new Error(phone);
        expect(store.actInMatch(match.code, phone.token, computer)).toBe("refused");
        // The phone took a seat: the computer fills the other, and the game starts
        expect(store.actInMatch(match.code, match.token, computer)).toBe("ok");
        vi.advanceTimersByTime(100);
        expect(match.view().phase).toBe("playing");
        expect(match.view().players.map((player) => player.computer)).toEqual([false, true]);
        expect(store.actInMatch(match.code, match.token, computer)).toBe("refused");
    });

    it("answers each move of the person on the phone with one of its own", () => {
        const match = hosted("three");
        store.actInMatch(match.code, match.token, computer);
        const phone = store.joinByCode(match.code, "Ana");
        if (typeof phone === "string") throw new Error(phone);
        vi.advanceTimersByTime(100);
        const start = match.view();
        expect(start.phase).toBe("playing");
        const taken = () => match.view().board.filter((cell) => cell !== null).length;
        // Whoever starts, after a beat the board waits on the person
        if (start.turn === 0) vi.advanceTimersByTime(THINK_MS + 100);
        expect(match.view().turn).toBe(1);
        const before = taken();
        const free = match.view().board.findIndex((cell) => cell === null);
        expect(store.actInMatch(match.code, phone.token, { type: "move", move: free })).toBe("ok");
        vi.advanceTimersByTime(THINK_MS + 100);
        expect(taken()).toBe(before + 2);
        expect(match.view().turn === 1 || match.view().phase === "over").toBe(true);
    });

    it("places its fleet in sea battle without being asked", () => {
        const match = hosted("sea");
        store.actInMatch(match.code, match.token, computer);
        store.joinByCode(match.code, "Ana");
        vi.advanceTimersByTime(THINK_MS + 200);
        expect(match.view().phase).toBe("placing");
        expect(match.view().sides![0].ready).toBe(true);
        expect(match.view().sides![1].ready).toBe(false);
    });
});
