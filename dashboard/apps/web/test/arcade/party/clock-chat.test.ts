/** A board game's clock and the talk between seats, as the server runs them. */

import * as engine from "../../../../arcade/src/lib/party/engine";
import * as store from "../../../../arcade/src/lib/party/match-store";
import { actionSchema } from "../../../../arcade/src/lib/party/schema";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

beforeEach(() => vi.useFakeTimers({ now: 1_000_000 }));
afterEach(() => {
    store.resetMatches();
    vi.useRealTimers();
});

/** A match on a shared screen with its two phones; `say` is what each hears. */
function hosted(minutes: 0 | 1 | 3 | 5, computer = false) {
    const opened = store.openMatch({
        kind: "three",
        ownerId: "owner",
        quiz: null,
        guests: true,
        playAs: null
    })!;
    const { code, token: screen } = opened;
    const events: store.PartyEvent[] = [];
    store.watchMatch(
        code,
        screen,
        (event) => events.push(event),
        () => undefined
    );
    store.actInMatch(code, screen, { type: "clock", minutes });
    const join = (name: string) => (store.joinByCode(code, name) as { token: string }).token;
    const ana = join("Ana");
    let ben = "";
    if (computer)
        store.actInMatch(code, screen, { type: "computer", level: "easy", name: "Computer" });
    else ben = join("Ben");
    const view = () => {
        vi.advanceTimersByTime(500);
        const views = events.filter((event) => event.type === "view");
        return (views.at(-1) as { view: engine.MatchView }).view;
    };
    return { code, screen, ana, ben, events, view };
}

describe("the clock", () => {
    it("loses the game for whoever lets their time run out", () => {
        const { code, ana, ben, view } = hosted(1);
        vi.advanceTimersByTime(20_000);
        expect(store.actInMatch(code, ana, { type: "move", move: 0 })).toBe("ok");
        expect(view().clock!.remainingMs[0]).toBeLessThanOrEqual(40_000);
        expect(view().clock!.running).toBe(1);
        vi.advanceTimersByTime(60_000);
        expect(view()).toMatchObject({ phase: "over", winner: 0, timedOut: true });
        expect(store.actInMatch(code, ben, { type: "move", move: 1 })).toBe("refused");
    });

    it("runs only on the mover's time, across turns", () => {
        const { code, ana, ben, view } = hosted(1);
        for (const [token, move] of [
            [ana, 0],
            [ben, 4],
            [ana, 1],
            [ben, 2]
        ] as const) {
            vi.advanceTimersByTime(25_000);
            expect(store.actInMatch(code, token, { type: "move", move })).toBe("ok");
        }
        expect(view().phase).toBe("playing");
        vi.advanceTimersByTime(10_000);
        expect(view()).toMatchObject({ phase: "over", winner: 1 });
    });

    it("never times the computer, and is off unless the host sets it", () => {
        const solo = hosted(1, true);
        store.actInMatch(solo.code, solo.ana, { type: "move", move: 0 });
        expect(solo.view().clock!.remainingMs[1]).toBe(60_000);
        expect(solo.view().phase).toBe("playing");
        store.resetMatches();
        const free = hosted(0);
        vi.advanceTimersByTime(60 * 60_000);
        expect(free.view().phase).toBe("playing");
        expect(free.view().clock).toBeNull();
    });

    it("is the host's to set, and never while a game runs", () => {
        const { code, screen, ana } = hosted(3);
        expect(store.actInMatch(code, ana, { type: "clock", minutes: 5 })).toBe("refused");
        expect(store.actInMatch(code, screen, { type: "clock", minutes: 5 })).toBe("refused");
    });
});

describe("chat", () => {
    const said = (events: store.PartyEvent[]) =>
        events.flatMap((event) => (event.type === "chat" ? [event.message] : []));

    it("passes a line on under the seated nickname, to a late screen too", () => {
        const { code, screen, ana, events } = hosted(0);
        expect(store.actInMatch(code, ana, { type: "chat", text: "<b>hi</b>" })).toBe("ok");
        expect(said(events)).toEqual([expect.objectContaining({ name: "Ana", text: "<b>hi</b>" })]);
        const late: store.PartyEvent[] = [];
        store.watchMatch(
            code,
            screen,
            (event) => late.push(event),
            () => undefined
        );
        expect(late.find((event) => event.type === "history")).toBeTruthy();
    });

    it("has none in a quiz, where it would give the answer away", () => {
        const { code } = store.openMatch({
            kind: "quiz",
            ownerId: "owner",
            quiz: {
                title: "T",
                questions: [
                    { text: "Q?", options: ["a", "b"], correct: [0], seconds: 10, image: null }
                ]
            },
            guests: true,
            playAs: null
        })!;
        const ana = (store.joinByCode(code, "Ana") as { token: string }).token;
        expect(store.actInMatch(code, ana, { type: "chat", text: "it is a" })).toBe("refused");
    });

    it("takes nothing from a screen without a seat", () => {
        const { code, screen } = hosted(0);
        expect(store.actInMatch(code, screen, { type: "chat", text: "hi" })).toBe("refused");
    });

    it("limits how much one seat says", () => {
        const { code, ana, events } = hosted(0);
        const send = () => {
            vi.advanceTimersByTime(200);
            return store.actInMatch(code, ana, { type: "chat", text: "again" });
        };
        for (let line = 0; line < 5; line++) expect(send()).toBe("ok");
        expect(send()).toBe("limited");
        expect(said(events)).toHaveLength(5);
        vi.advanceTimersByTime(10_000);
        expect(send()).toBe("ok");
    });

    it("cleans and bounds what is written, and knows only its reactions", () => {
        const parse = (text: string) => actionSchema.safeParse({ type: "chat", text });
        expect(parse("  a\u202E  b  ").data).toEqual({ type: "chat", text: "a b" });
        expect(parse("   ").success).toBe(false);
        expect(parse("x".repeat(121)).success).toBe(false);
        expect(actionSchema.safeParse({ type: "react", reaction: "<img>" }).success).toBe(false);
    });
});
