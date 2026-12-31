/** Prism Rush inside a match: what each screen is sent, the computer, and the
 *  server's seats. */

import { afterEach, describe, expect, it, vi } from "vitest";
import * as engine from "../../../../arcade/src/lib/party/engine";
import * as store from "../../../../arcade/src/lib/party/match-store";
import { actionSchema } from "../../../../arcade/src/lib/party/schema";
import { computerAction } from "../../../../arcade/src/lib/party/computer";
import { defaultRules } from "../../../../arcade/src/lib/party/house-rules";

const NOW = 1_000_000;
const HOST = { host: true, playerId: null };

function seated(count: number, over: Record<string, string | number | boolean> = {}, computer = false) {
    const rules = { ...defaultRules("shed"), players: count, ...over };
    let match = engine.createMatch("shed", { rules });
    for (let i = 0; i < count; i++)
        match = engine.joinMatch(match, { id: String(i), name: `P${i}`, computer }, NOW) ?? match;
    return match;
}

afterEach(() => {
    store.resetMatches();
    vi.useRealTimers();
});

describe("the match", () => {
    it("deals once every seat is taken, two to ten", () => {
        for (const count of [2, 10]) {
            const match = seated(count);
            expect(match.phase).toBe("playing");
            expect(match.shed!.table.hands).toHaveLength(count);
        }
    });

    it("lets the host deal early with at least two", () => {
        let match = engine.createMatch("shed");
        match = engine.joinMatch(match, { id: "0", name: "A" }, NOW)!;
        expect(engine.act(match, HOST, { type: "start" }, NOW)).toBeNull();
        match = engine.joinMatch(match, { id: "1", name: "B" }, NOW)!;
        const dealt = engine.act(match, HOST, { type: "start" }, NOW)!;
        expect(dealt.shed!.table.hands).toHaveLength(2);
    });

    it("never sends a seat another seat's cards, or the deck, or the seed", () => {
        const match = seated(4);
        const hands = match.shed!.table.hands;
        for (const viewer of [null, "0", "1", "2", "3"]) {
            const view = engine.viewFor(match, { host: true, playerId: viewer }, NOW);
            const shed = view.shed!;
            expect(shed.hand).toEqual(
                viewer === null ? [] : [...hands[Number(viewer)]!].sort((a, b) => a - b)
            );
            expect(shed.counts).toEqual([7, 7, 7, 7]);
            const wire = JSON.parse(JSON.stringify(view));
            for (const secret of ["table", "seed", "draw", "hands", "discard"])
                expect(wire.shed).not.toHaveProperty(secret);
            // Every list of cards in it is the viewer's own or the face-up pile
            const own = new Set([...shed.hand, ...shed.pile]);
            for (const card of shed.options.playable) expect(own.has(card)).toBe(true);
            expect(wire.shed.options.playable.length).toBeLessThanOrEqual(shed.hand.length);
        }
    });

    it("refuses a card action from nobody, and a malformed one", () => {
        const match = seated(2);
        expect(engine.act(match, HOST, { type: "card", do: "draw" }, NOW)).toBeNull();
        expect(
            engine.act(match, { host: false, playerId: "0" }, { type: "card", do: "play" }, NOW)
        ).toBeNull();
        expect(actionSchema.safeParse({ type: "card", do: "steal" }).success).toBe(false);
        expect(actionSchema.safeParse({ type: "card", do: "play", card: 999 }).success).toBe(false);
        expect(actionSchema.safeParse({ type: "card", do: "play", card: 3, color: 4 }).success).toBe(
            false
        );
    });
});

/** Plays a table of computers to its end; every action it picks must be taken. */
function finish(start: engine.Match, level: "easy" | "hard") {
    let match = start;
    const seen = new Set<string>();
    for (let step = 0; step < 20_000 && match.phase !== "over"; step++) {
        let next: engine.Match | null = null;
        for (let seat = 0; seat < match.players.length && !next; seat++) {
            const action = computerAction(match, seat, level);
            if (!action) continue;
            expect(actionSchema.safeParse(action).success).toBe(true);
            next = engine.act(match, { host: false, playerId: String(seat) }, action, NOW);
            expect(next, `${level} step ${step} ${JSON.stringify(action)}`).not.toBeNull();
        }
        expect(next, `nothing to do at step ${step}`).not.toBeNull();
        match = next!;
        for (const event of match.shed!.events) seen.add(event);
    }
    expect(match.phase).toBe("over");
    return { match, seen };
}

describe("the computer", () => {
    const EVERY = {
        stackTwo: true,
        stackFour: true,
        twoOnFour: true,
        fourOnTwo: true,
        jumpIn: true,
        sevenZero: true,
        drawUntil: true,
        forcePlay: true
    };

    const TABLES: Record<string, string | number | boolean>[] = [
        {},
        EVERY,
        { challenge: false, scoring: "round" }
    ];

    it.each([2, 4, 10])("plays whole matches legally with %i at the table", (count) => {
        for (const level of ["easy", "hard"] as const)
            for (const rules of TABLES) {
                const { match } = finish(seated(count, rules, true), level);
                expect(match.shed!.winner).not.toBeNull();
            }
    }, 60_000);

    it("calls, catches, stacks and jumps along the way", () => {
        const seen = new Set<string>();
        for (let i = 0; i < 12; i++)
            for (const each of finish(seated(4, EVERY, true), i % 2 ? "easy" : "hard").seen)
                seen.add(each);
        for (const event of ["call", "catch", "jump", "swap", "rotate", "penalty"])
            expect(seen).toContain(event);
    }, 60_000);
});

describe("on the server", () => {
    it("seats several computers, and shows the screen no hand", () => {
        vi.useFakeTimers();
        const opened = store.openMatch({
            kind: "shed",
            ownerId: "u",
            quiz: null,
            guests: true,
            playAs: null
        })!;
        const views: engine.MatchView[] = [];
        store.watchMatch(
            opened.code,
            opened.token,
            (event) => event.type === "view" && views.push(event.view),
            () => undefined
        );
        for (const name of ["C1", "C2", "C3", "C4"])
            expect(
                store.actInMatch(opened.code, opened.token, {
                    type: "computer",
                    level: "hard",
                    name
                })
            ).toBe("ok");
        const plies = () => views.at(-1)!.shed?.ply ?? 0;
        vi.advanceTimersByTime(30_000);
        expect(plies()).toBeGreaterThan(5);
        for (const view of views) expect(view.shed?.hand ?? []).toEqual([]);
    });
});
