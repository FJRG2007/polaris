/** A player who drops: the seat is held, played or forfeited, and given back. */

import * as store from "../../../../arcade/src/lib/party/match-store";
import * as presence from "../../../../arcade/src/lib/party/presence";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MatchView } from "../../../../arcade/src/lib/party/engine";
import type { PartyKind } from "../../../../arcade/src/lib/party/schema";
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

function seated(kind: PartyKind) {
    const match = store.openMatch({
        kind,
        ownerId: "ana",
        quiz: null,
        guests: true,
        playAs: "Ana",
        record
    })!;
    const other = (store.joinByCode(match.code, "Bea", "bea") as { token: string }).token;
    return { ...match, other };
}

function watch(code: string, token: string) {
    const views: MatchView[] = [];
    const stop = store.watchMatch(
        code,
        token,
        (event) => void (event.type === "view" && views.push(event.view)),
        () => undefined
    )!;
    return { stop, view: () => views.at(-1)! };
}

const bea = (view: MatchView) => view.players.find((player) => player.name === "Bea")!;
const pieces = (view: MatchView) => view.board.filter((cell) => cell !== null).length;

describe("a casual seat", () => {
    const start = () => {
        const match = seated("three");
        const ana = watch(match.code, match.token);
        const other = watch(match.code, match.other);
        store.actInMatch(match.code, match.token, { type: "move", move: 0 });
        return { match, ana, other };
    };

    it("is counted down, played by the computer and given back", () => {
        const { match, ana, other } = start();
        other.stop();
        vi.advanceTimersByTime(presence.AWAY_GRACE_MS + 3_000);
        expect(bea(ana.view()).away).toMatchObject({ standIn: true });
        expect(bea(ana.view()).computer).toBe(false);
        expect(pieces(ana.view())).toBe(2);
        const back = watch(match.code, match.other);
        vi.advanceTimersByTime(1_000);
        expect(back.view().you.seat).toBe(1);
        expect(bea(ana.view()).away).toBeUndefined();
    });

    it("goes to a newcomer only once its hold has run out", () => {
        const { match, other } = start();
        other.stop();
        vi.advanceTimersByTime(presence.CASUAL_HOLD_MS - 2_000);
        expect(store.joinByCode(match.code, "Cal")).toBe("full");
        vi.advanceTimersByTime(4_000);
        expect(store.joinByCode(match.code, "Cal")).toMatchObject({ token: expect.any(String) });
        expect(store.holdsSeat(match.code, match.other)).toBe(false);
    });

    it("stands still when nobody is left to see it", () => {
        const { match, ana, other } = start();
        other.stop();
        ana.stop();
        vi.advanceTimersByTime(presence.CASUAL_HOLD_MS * 2);
        expect(pieces(watch(match.code, match.token).view())).toBe(1);
    });

    it("notices a screen that stopped answering though its stream is open", () => {
        const { match, ana } = start();
        store.touchSeat(match.code, match.other);
        vi.advanceTimersByTime(presence.SILENT_MS + 2_000);
        expect(bea(ana.view()).away).toBeDefined();
        store.touchSeat(match.code, match.other);
        vi.advanceTimersByTime(1_000);
        expect(bea(ana.view()).away).toBeUndefined();
    });

    it("is found again by its account", () => {
        const { match } = start();
        expect(store.seatOf(match.code, "bea")).toBe(match.other);
        expect(store.seatOf(match.code, "cal")).toBeNull();
    });
});

describe("a duel", () => {
    it("is forfeited by who does not come back in time, with no stand-in", () => {
        const match = seated("four");
        const ana = watch(match.code, match.token);
        const other = watch(match.code, match.other);
        store.actInMatch(match.code, match.token, { type: "move", move: 0 });
        other.stop();
        vi.advanceTimersByTime(presence.COMPETITIVE_HOLD_MS - 2_000);
        expect(bea(ana.view()).away).toMatchObject({ standIn: false });
        expect(ana.view().phase).toBe("playing");
        vi.advanceTimersByTime(4_000);
        expect(ana.view().phase).toBe("over");
        expect(ana.view().winner).toBe(0);
        expect(record.mock.calls.map(([each]) => [each.userId, each.outcome])).toEqual([
            ["ana", "win"],
            ["bea", "loss"]
        ]);
    });

    it("is declared per game, casual unless said", () => {
        expect(presence.isCompetitive("chess")).toBe(true);
        expect(presence.isCompetitive("parchis")).toBe(false);
    });
});
