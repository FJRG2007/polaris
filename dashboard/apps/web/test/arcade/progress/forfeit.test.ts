/** Walking out of a server-held match is a loss, once, and only a started one. */

import * as store from "../../../../arcade/src/lib/party/match-store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MatchResult } from "../../../../arcade/src/lib/progress/round";

let record: ReturnType<typeof vi.fn<(result: MatchResult) => Promise<void>>>;

beforeEach(() => {
    vi.useFakeTimers();
    record = vi.fn(async () => undefined);
});
afterEach(() => {
    store.resetMatches();
    vi.useRealTimers();
});

const outcomes = () => record.mock.calls.map(([each]) => [each.userId, each.outcome]);

/** Three in a row between Ana, who opened it, and Bea. */
function seated(second: string | null = "bea") {
    const match = store.openMatch({
        kind: "three",
        ownerId: "ana",
        quiz: null,
        guests: true,
        playAs: "Ana",
        record
    })!;
    const other = (store.joinByCode(match.code, "Bea", second ?? undefined) as { token: string }).token;
    return { ...match, other };
}

type Seated = ReturnType<typeof seated>;

const move = (match: Seated, held: string, at: number) =>
    store.actInMatch(match.code, held, { type: "move", move: at });

const watch = (match: Seated, held: string) =>
    store.watchMatch(
        match.code,
        held,
        () => undefined,
        () => undefined
    )!;

describe("walking out of a started match", () => {
    it("is a loss for who leaves and a win for who stays", () => {
        const match = seated();
        move(match, match.token, 0);
        expect(store.actInMatch(match.code, match.other, { type: "leave" })).toBe("ok");
        expect(outcomes()).toEqual([
            ["ana", "win"],
            ["bea", "loss"]
        ]);
        expect(record.mock.calls[0]![0]).toMatchObject({ forfeit: true, events: {} });
        // Ending it afterwards adds nothing
        store.closeMatch(match.code, match.token);
        expect(record).toHaveBeenCalledTimes(2);
    });

    it("is the host's loss when the host ends it", () => {
        const match = seated();
        move(match, match.token, 0);
        store.closeMatch(match.code, match.token);
        expect(outcomes()).toEqual([
            ["ana", "loss"],
            ["bea", "win"]
        ]);
    });

    it("still gives the account its win when a guest leaves", () => {
        const match = seated(null);
        move(match, match.token, 0);
        store.actInMatch(match.code, match.other, { type: "leave" });
        expect(outcomes()).toEqual([["ana", "win"]]);
    });

    it("records nothing before the first move", () => {
        const match = seated();
        store.actInMatch(match.code, match.other, { type: "leave" });
        store.closeMatch(match.code, match.token);
        store.closeMatch(seated().code, "nobody");
        expect(record).not.toHaveBeenCalled();
    });

    it("adds nothing to a match that already ended", () => {
        const match = seated();
        [0, 3, 1, 4, 2].forEach((at, turn) =>
            move(match, turn % 2 ? match.other : match.token, at)
        );
        store.actInMatch(match.code, match.other, { type: "leave" });
        store.closeMatch(match.code, match.token);
        expect(record).toHaveBeenCalledTimes(2);
    });

    it("records nothing against the computer alone", () => {
        const match = store.openMatch({
            kind: "three",
            ownerId: "ana",
            quiz: null,
            guests: false,
            playAs: "Ana",
            computer: { level: "easy", name: "Computer" },
            record
        })!;
        store.actInMatch(match.code, match.token, { type: "move", move: 0 });
        store.closeMatch(match.code, match.token);
        expect(record).not.toHaveBeenCalled();
    });

    it("is the loss of whoever had already gone, not of who ends it after", () => {
        const match = seated();
        watch(match, match.token);
        const unwatch = watch(match, match.other);
        move(match, match.token, 0);
        unwatch();
        vi.advanceTimersByTime(store.GONE_MS);
        store.closeMatch(match.code, match.token);
        expect(outcomes()).toEqual([
            ["ana", "win"],
            ["bea", "loss"]
        ]);
    });

    it("does not count a stream that only just dropped", () => {
        const match = seated();
        const unwatch = watch(match, match.other);
        move(match, match.token, 0);
        unwatch();
        store.closeMatch(match.code, match.token);
        expect(outcomes()).toEqual([
            ["ana", "loss"],
            ["bea", "win"]
        ]);
    });

    it("does not let a host remove a present opponent to dodge the loss", () => {
        const match = seated();
        let bea = "";
        store.watchMatch(
            match.code,
            match.other,
            (event) => {
                if (event.type === "view") bea = event.view.you.playerId!;
            },
            () => undefined
        );
        move(match, match.token, 0);
        store.actInMatch(match.code, match.token, { type: "kick", playerId: bea });
        expect(outcomes()).toEqual([
            ["ana", "loss"],
            ["bea", "win"]
        ]);
    });

    it("settles an idle match against who is gone, and nothing where all are", () => {
        const one = seated();
        watch(one, one.token);
        const unwatch = watch(one, one.other);
        move(one, one.token, 0);
        unwatch();
        vi.advanceTimersByTime(store.IDLE_MS);
        expect(outcomes()).toEqual([
            ["ana", "win"],
            ["bea", "loss"]
        ]);
        record.mockClear();
        const both = seated();
        const left = [watch(both, both.token), watch(both, both.other)];
        move(both, both.token, 0);
        for (const leave of left) leave();
        vi.advanceTimersByTime(store.IDLE_MS);
        expect(record).not.toHaveBeenCalled();
    });
});
