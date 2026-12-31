/** A chess match: its clocks, offers and endings, the computer that plays it and
 *  the server that holds it. */

import { afterEach, describe, expect, it, vi } from "vitest";
import * as engine from "../../../../arcade/src/lib/party/engine";
import * as bot from "../../../../arcade/src/lib/party/chess/bot";
import * as game from "../../../../arcade/src/lib/party/chess/game";
import * as store from "../../../../arcade/src/lib/party/match-store";
import * as board from "../../../../arcade/src/lib/party/chess/board";
import { parseChessRules } from "../../../../arcade/src/lib/party/chess/options";
import { actionSchema, type Action } from "../../../../arcade/src/lib/party/schema";

const square = (name: string) => (Number(name[1]) - 1) * 8 + "abcdefgh".indexOf(name[0]!);
const move = (text: string): Action => ({
    type: "move",
    move: square(text.slice(0, 2)) * 64 + square(text.slice(2))
});
const offer = (what: Extract<Action, { type: "chess" }>["do"]): Action => ({
    type: "chess",
    do: what
});

function seated(rules: Record<string, string> = {}, computer = false) {
    let match = engine.createMatch("chess", { rules: parseChessRules(rules)! });
    match = engine.joinMatch(match, { id: "a", name: "Ana" }, 0)!;
    return engine.joinMatch(match, { id: "b", name: "Ben", computer }, 0)!;
}

const by = (match: engine.Match, seat: 0 | 1, action: Action, now = 1_000) =>
    engine.act(match, { host: false, playerId: seat ? "b" : "a" }, action, now);

function moves(match: engine.Match, list: string, now = 1_000) {
    for (const each of list.split(" ")) match = by(match, match.turn, move(each), now)!;
    return match;
}

afterEach(() => {
    vi.useRealTimers();
    store.resetMatches();
});

describe("a chess match", () => {
    it("refuses setups and actions it does not offer", () => {
        expect(parseChessRules({ clock: "0+1" })).toBeNull();
        expect(parseChessRules({ other: "x" })).toBeNull();
        expect(actionSchema.safeParse({ type: "move", move: 1, promotion: "k" }).success).toBe(false);
        expect(actionSchema.safeParse({ type: "chess", do: "win" }).success).toBe(false);
        const match = seated();
        expect(by(match, 1, move("e7e5"))).toBeNull();
        expect(by(match, 0, { type: "clock", minutes: 1 })).toBeNull();
    });

    it("lets only the host set it up, and not while it is played", () => {
        const lobby = engine.createMatch("chess");
        const action: Action = { type: "rules", rules: { clock: "3+2" } };
        expect(engine.act(lobby, { host: false, playerId: "a" }, action, 0)).toBeNull();
        expect(engine.act(lobby, { host: true, playerId: null }, action, 0)!.rules.clock).toBe("3+2");
        expect(engine.act(seated(), { host: true, playerId: "a" }, action, 0)).toBeNull();
    });

    it("runs a clock with its increment and ends on time", () => {
        let match = seated({ clock: "3+2" });
        expect(match.deadline).toBe(180_000);
        match = by(match, 0, move("e2e4"), 10_000)!;
        expect(match.banks).toEqual([172_000, 180_000]);
        expect(match.deadline).toBe(190_000);
        expect(by(match, 1, move("e7e5"), 190_000)).toBeNull();
        const over = engine.tick(match, 190_000)!;
        expect(over.phase).toBe("over");
        expect(over.winner).toBe(0);
        expect(over.chess!.reason).toBe("time");
    });

    it("draws on time where the other side could never mate", () => {
        const match = seated({ clock: "1+0" });
        // White to move and out of time, with black down to its king
        const state = { ...game.newChess(board.STANDARD_START, false, 0) };
        const spy = vi.spyOn(board, "startBoard");
        spy.mockImplementation(() => board.fromFen("4k3/8/8/8/8/8/4P3/4K3 w - - 0 1"));
        const over = engine.tick({ ...match, chess: state }, 60_000)!;
        spy.mockRestore();
        expect(over.winner).toBe("draw");
        expect(over.chess!.reason).toBe("timeMaterial");
    });

    it("resigns, and swaps colors for the rematch", () => {
        const over = by(seated(), 0, offer("resign"))!;
        expect(over.winner).toBe(1);
        expect(over.chess!.reason).toBe("resign");
        const again = by(over, 0, { type: "rematch" })!;
        expect(again.chess!.white).toBe(1);
        expect(again.turn).toBe(1);
        expect(again.chess!.moves).toHaveLength(0);
    });

    it("draws only when the other side agrees", () => {
        const asked = by(seated(), 0, offer("offerDraw"))!;
        expect(asked.chess!.offer).toEqual({ kind: "draw", by: 0 });
        expect(by(asked, 0, offer("acceptDraw"))).toBeNull();
        expect(by(asked, 1, offer("declineDraw"))!.chess!.offer).toBeNull();
        const agreed = by(asked, 1, offer("acceptDraw"))!;
        expect(agreed.winner).toBe("draw");
        expect(agreed.chess!.reason).toBe("agreement");
    });

    it("takes a move back only when the other side accepts", () => {
        const played = moves(seated(), "e2e4 e7e5 g1f3");
        const asked = by(played, 0, offer("askTakeback"))!;
        expect(asked.chess!.moves).toHaveLength(3);
        const back = by(asked, 1, offer("acceptTakeback"))!;
        expect(back.chess!.san).toEqual(["e4", "e5"]);
        expect(back.turn).toBe(0);
        // Moving instead is a no
        expect(by(asked, 1, move("b8c6"))!.chess!.offer).toBeNull();
        // Asked on your own turn, your move and the reply both go
        const two = by(by(played, 1, offer("askTakeback"))!, 0, offer("acceptTakeback"))!;
        expect(two.chess!.san).toEqual(["e4"]);
        expect(by(seated(), 0, offer("askTakeback"))).toBeNull();
    });

    it("is answered by the computer at once", () => {
        const match = moves(seated({}, true), "e2e4 e7e5");
        expect(by(match, 0, offer("askTakeback"))!.chess!.moves).toHaveLength(0);
        expect(by(match, 0, offer("offerDraw"))).toBeNull();
    });

    it("starts Chess960 from one of its positions", () => {
        const match = seated({ variant: "chess960" });
        expect(match.chess!.chess960).toBe(true);
        expect(match.chess!.start).toBeGreaterThanOrEqual(0);
        expect(match.chess!.start).toBeLessThan(960);
    });
});

describe("the chess computer", () => {
    const fresh = game.newChess(board.STANDARD_START, false, 0);

    it.each(["easy", "medium", "hard"] as const)(
        "%s plays a legal move within its time",
        (strength) => {
            const started = Date.now();
            const found = bot.bestMove(fresh, strength)!;
            expect(board.legalMoves(game.boardAt(fresh))).toContain(found);
            // Generous over the limit: a shared runner is slow
            expect(Date.now() - started).toBeLessThan(bot.LEVELS[strength].ms + 1_500);
        }
    );

    it("takes a mate in one", () => {
        let state = fresh;
        for (const each of ["f2f3", "e7e5", "g2g4"]) {
            const action = move(each) as { move: number };
            state = game.playChess(state, action.move)!.state;
        }
        const found = bot.bestMove(state, "medium")!;
        expect(game.sanOf(game.boardAt(state), found)).toBe("Qh4#");
    });

    it("gives up a search nobody waits for", async () => {
        await expect(bot.thinkInSlices(fresh, "hard", () => false)).resolves.toBeNull();
    });

    it("plays a whole game against itself to an end", () => {
        let state = fresh;
        let seed = 7;
        const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
        const quick = bot.LEVELS.easy;
        for (let ply = 0; ply < 600 && !state.reason; ply++) {
            const found = bot.bestMove(state, "easy", random)!;
            const from = board.fromOf(found);
            const letter = (Object.keys(game.PROMOTIONS) as game.Promotion[]).find(
                (each) => game.PROMOTIONS[each] === board.promotionOf(found)
            );
            state = game.playChess(state, from * 64 + board.toOf(found), letter)!.state;
        }
        expect(quick.depth).toBe(2);
        expect(state.reason).not.toBeNull();
    }, 60_000);
});

describe("chess on the server", () => {
    it("answers a move with the computer's, without holding the caller", async () => {
        vi.useFakeTimers();
        const opened = store.openMatch({
            kind: "chess",
            ownerId: "u",
            quiz: null,
            guests: false,
            playAs: "Ana",
            color: 0,
            rules: parseChessRules({ strength: "easy" })!
        })!;
        const views: engine.MatchView[] = [];
        store.watchMatch(
            opened.code,
            opened.token,
            (event) => event.type === "view" && views.push(event.view),
            () => undefined
        );
        const act = (action: Action) => store.actInMatch(opened.code, opened.token, action);
        expect(act({ type: "computer", level: "hard", name: "Box" })).toBe("ok");
        expect(act(move("e2e4"))).toBe("ok");
        await vi.advanceTimersByTimeAsync(5_000);
        expect(views.at(-1)!.chess!.moves).toHaveLength(2);
        expect(views.at(-1)!.turn).toBe(0);
        // Taken back, the game waits on the player again
        expect(act(offer("askTakeback"))).toBe("ok");
        await vi.advanceTimersByTimeAsync(5_000);
        expect(views.at(-1)!.chess!.moves).toHaveLength(0);
    });
});
