/** Choosing a color or a random one in the party games, and a chess clock of
 *  one's own. */

import { describe, expect, it, vi } from "vitest";
import * as engine from "../../../../arcade/src/lib/party/engine";
import * as store from "../../../../arcade/src/lib/party/match-store";
import { ringSquare } from "../../../../arcade/src/lib/party/race/parchis";
import type { Action, PartyKind } from "../../../../arcade/src/lib/party/schema";
import { colorSwatches } from "../../../../arcade/src/screens/kit/party/color-pick";
import { gameOptions, parseRules, sanitizeRules } from "../../../../arcade/src/lib/party/house-rules";
import { clockOf, parseChessRules } from "../../../../arcade/src/lib/party/chess/options";
import { assignColors, COLOR_NAMES, type ColorWish } from "../../../../arcade/src/lib/party/colors";

/** The rule that seats this many, in the games that ask how many play. */
function seatsOf(kind: PartyKind, seats: number) {
    const option = gameOptions(kind).players;
    if (!option) return {};
    return { players: option.type === "choice" ? String(seats) : seats };
}

function seated(
    kind: PartyKind,
    wishes: (ColorWish | undefined)[],
    drawColors = false,
    seats = wishes.length
) {
    let match = engine.createMatch(kind, {
        drawColors,
        rules: parseRules(kind, seatsOf(kind, seats))!
    });
    wishes.forEach((color, seat) => {
        const player = { id: String(seat), name: `P${seat}`, color };
        match = engine.joinMatch(match, player, 0) ?? match;
    });
    return match;
}

const by = (match: engine.Match, seat: number, action: Action) =>
    engine.act(match, { host: seat === 0, playerId: String(seat) }, action, 0);

const resign = (match: engine.Match) => by(match, 0, { type: "chess", do: "resign" })!;

describe("a chess clock of one's own", () => {
    it("takes 1 to 180 minutes and 0 to 60 seconds", () => {
        for (const clock of ["none", "1+0", "3+2", "15+10", "30+0", "7+3", "180+60"])
            expect(parseChessRules({ clock })?.clock).toBe(clock);
        for (const clock of ["0+1", "181+0", "5+61", "05+1", "5", "5+", "1.5+0", "-1+0"])
            expect(parseChessRules({ clock })).toBeNull();
        expect(parseRules("chess", { clock: "42+7" })?.clock).toBe("42+7");
        expect(sanitizeRules("chess", { clock: "999+0" }).clock).toBe("none");
        expect(clockOf("42+7")).toEqual({ time: 42 * 60_000, increment: 7_000 });
        expect(clockOf("none")).toEqual({ time: 0, increment: 0 });
    });
});

describe("handing out colors", () => {
    it("gives a chosen color to whoever holds it first and fills the rest", () => {
        const wishes = [2, 2, "random", undefined] as const;
        const colors = assignColors({
            wishes,
            standard: [0, 1, 2, 3],
            count: 4,
            draw: false,
            random: () => 0
        });
        expect(colors[0]).toBe(2);
        expect(new Set(colors).size).toBe(4);
    });

    it("draws for those who asked for nothing only where asked to", () => {
        const base = { wishes: [undefined, undefined], standard: [0, 1], count: 2 };
        expect(assignColors({ ...base, draw: false })).toEqual([0, 1]);
        expect(assignColors({ ...base, draw: true, random: () => 0.9 })).toEqual([1, 0]);
    });

    it("names one swatch for each color of each game", () => {
        for (const [kind, names] of Object.entries(COLOR_NAMES))
            expect(colorSwatches(kind as PartyKind)).toHaveLength(names.length);
    });
});

describe("colors in a match", () => {
    it("keeps the usual sides on one device and swaps white on a rematch", () => {
        const first = seated("chess", [undefined, undefined]);
        expect(first.chess!.white).toBe(0);
        const again = by(resign(first), 0, { type: "rematch" })!;
        expect(again.chess!.white).toBe(1);
        expect(again.colors).toEqual([1, 0]);
    });

    it("gives the side asked for against the computer, and keeps it", () => {
        const match = seated("chess", [1, undefined], true);
        expect(match.colors).toEqual([1, 0]);
        expect(match.chess!.white).toBe(1);
        expect(match.turn).toBe(1);
        const again = by(resign(match), 0, { type: "rematch" })!;
        expect(again.chess!.white).toBe(1);
    });

    it("lets a seat change color between rounds, never onto a held one", () => {
        const over = resign(seated("chess", [0, undefined]));
        expect(by(over, 1, { type: "color", color: 0 })).toBeNull();
        expect(by(over, 1, { type: "color", color: 2 })).toBeNull();
        const moved = by(over, 0, { type: "color", color: 1 })!;
        expect(by(moved, 0, { type: "rematch" })!.colors).toEqual([1, 0]);
        expect(by(seated("chess", [0, 1]), 0, { type: "color", color: "random" })).toBeNull();
    });

    it("starts a parchis pawn from the arm of its color", () => {
        const match = seated("parchis", [1, undefined]);
        expect(match.colors).toEqual([1, 2]);
        expect(match.race!.colors).toEqual([1, 2]);
        expect(ringSquare(2, 0, 0, match.race!.colors)).toBe(22);
        const drawn = seated("parchis", [1, undefined], true);
        expect(drawn.colors).toEqual([1, 3]);
    });

    it("works in every game that has colors and none that has not", () => {
        for (const kind of Object.keys(COLOR_NAMES) as PartyKind[]) {
            const match = seated(kind, [1, undefined]);
            const count = COLOR_NAMES[kind]!.length;
            expect(match.players[0]!.color).toBe(1);
            if (match.colors.length) {
                expect(match.colors[0]).toBe(1);
                expect(match.colors[1]).toBeLessThan(count);
                expect(match.colors[1]).not.toBe(1);
            }
        }
        expect(by(seated("quiz", [undefined]), 0, { type: "color", color: 0 })).toBeNull();
    });
});

describe("against the computer on the server", () => {
    it("lets the computer open where the player takes black", async () => {
        vi.useFakeTimers();
        const opened = store.openMatch({
            kind: "chess",
            ownerId: "colors",
            quiz: null,
            guests: false,
            playAs: "Ana",
            color: 1,
            computer: { level: "easy", name: "Box" }
        })!;
        const views: engine.MatchView[] = [];
        store.watchMatch(
            opened.code,
            opened.token,
            (event) => event.type === "view" && views.push(event.view),
            () => undefined
        );
        await vi.advanceTimersByTimeAsync(5_000);
        expect(views.at(-1)!.colors).toEqual([1, 0]);
        expect(views.at(-1)!.chess!.moves).toHaveLength(1);
        expect(views.at(-1)!.turn).toBe(0);
        store.resetMatches();
        vi.useRealTimers();
    });
});
