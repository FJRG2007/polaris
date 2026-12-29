/**
 * A match put on a TV: the opener keeps a seat to play from, and the TV holds a
 * host's place of its own that sees no player's side.
 */

import { beforeEach, describe, expect, it } from "vitest";
import * as matches from "../../../../arcade/src/lib/party/match-store";
import type { MatchView } from "../../../../arcade/src/lib/party/engine";

function view(code: string, token: string): MatchView {
    let seen: MatchView | null = null;
    const stop = matches.watchMatch(
        code,
        token,
        (event) => {
            if (event.type === "view") seen = event.view;
        },
        () => undefined
    );
    stop?.();
    return seen!;
}

const open = () =>
    matches.openMatch({
        kind: "four",
        ownerId: "owner",
        quiz: null,
        guests: true,
        playAs: "Sample"
    })!;

beforeEach(() => matches.resetMatches());

describe("the opener and the TV", () => {
    it("gives the opener a seat and the TV none", () => {
        const match = open();
        expect(view(match.code, match.token).you).toMatchObject({ host: true, seat: 0 });
        expect(view(match.code, match.screen).you).toMatchObject({
            host: true,
            seat: null,
            playerId: null
        });
    });

    it("lets the opener play the computer from their device", () => {
        const match = open();
        const computer = { type: "computer", level: "easy", name: "Computer" } as const;
        expect(matches.actInMatch(match.code, match.token, computer)).toBe("ok");
        expect(view(match.code, match.token).phase).toBe("playing");
        expect(matches.actInMatch(match.code, match.token, { type: "move", move: 0 })).toBe("ok");
    });

    it("is hosted and ended by the TV's token", () => {
        const match = open();
        expect(matches.hostsMatch(match.code, match.screen, "owner")).toBe("four");
        expect(matches.hostsMatch(match.code, match.screen, "somebody")).toBeNull();
        expect(matches.closeMatch(match.code, match.screen)).toBe(true);
    });
});
