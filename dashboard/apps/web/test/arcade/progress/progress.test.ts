/** Progress is written by the server's own matches, once, and shown to few. */

import { fakeDb } from "./fake-db";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
    user: null as null | { id: string; name: string },
    together: true,
    notices: [] as { userId: string; title: string; dedupKey: string }[],
    db: null as any
}));

vi.mock("@polaris/db", () => ({
    prisma: new Proxy({}, { get: (_, key: string) => state.db[key] })
}));
vi.mock("@polaris/app-host", () => ({
    host: {
        session: {
            requireUser: async () => {
                if (!state.user) throw new Error("redirect");
                return state.user;
            },
            requirePermission: async () => state.user,
            sessionCan: async () => state.together
        },
        requestContext: { clientIp: async () => "192.0.2.1" },
        rateLimitService: { rateLimit: async () => ({ ok: true, retryAfterMs: 0 }) },
        i18nLocaleService: { getUserLocale: async () => "en-US" },
        notificationsDispatch: {
            notify: async (notice: (typeof state.notices)[number]) =>
                void state.notices.push(notice)
        }
    }
}));

import { progressOf } from "../../../../arcade/src/lib/progress/read";
import * as store from "../../../../arcade/src/lib/party/match-store";
import { dayOf } from "../../../../arcade/src/lib/party/puzzle/seeded";
import { generate } from "../../../../arcade/src/lib/party/sudoku/generator";
import type { MatchView } from "../../../../arcade/src/lib/party/engine";
import { recordMatch } from "../../../../arcade/src/lib/progress/record";
import type { MatchResult } from "../../../../arcade/src/lib/progress/round";
import { leaderboard } from "../../../../arcade/src/lib/progress/leaderboard";
import { POST as open } from "../../../../arcade/src/routes/api/arcade/party/route";
import * as progressRoute from "../../../../arcade/src/routes/api/arcade/progress/route";
import { POST as act } from "../../../../arcade/src/routes/api/arcade/party/[code]/act/route";

const result = (extra: Partial<MatchResult> = {}): MatchResult => ({
    matchId: "m1",
    userId: "ana",
    game: "chess",
    mode: "online",
    opponent: "person",
    outcome: "win",
    score: null,
    durationMs: 5000,
    events: {},
    ...extra
});

const send = (body: unknown, method = "POST") =>
    new Request("http://polaris.test/api", {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body)
    });

beforeEach(() => {
    state.db = fakeDb();
    state.user = { id: "ana", name: "Ana" };
    state.together = true;
    state.notices = [];
});
afterEach(() => store.resetMatches());

describe("recording a match", () => {
    it("counts it once however often it is recorded", async () => {
        await recordMatch(result());
        await recordMatch(result());
        const { game, overall } = await progressOf("ana", "chess");
        expect(game).toMatchObject({ played: 1, wins: 1, streak: 1, winRate: 100 });
        // 10 for playing, 20 for winning, 50 for the first win
        expect(overall.xp).toBe(80);
        expect(state.db.arcadeMatchResult.rows).toHaveLength(1);
    });

    it("unlocks an achievement once and says so once", async () => {
        await recordMatch(result());
        await recordMatch(result({ matchId: "m2" }));
        const ids = state.db.arcadeAchievement.rows.map((row: any) => row.achievementId);
        expect(ids).toEqual(["chess.firstWin"]);
        expect(state.notices).toHaveLength(1);
        expect(state.notices[0]).toMatchObject({ userId: "ana", title: "Achievement unlocked" });
    });

    it("keeps streaks and bests across wins and losses", async () => {
        for (const [matchId, outcome, durationMs] of [
            ["a", "win", 9000],
            ["b", "win", 4000],
            ["c", "loss", 1000]
        ] as const)
            await recordMatch(result({ matchId, outcome, durationMs }));
        const { game } = await progressOf("ana", "chess");
        expect(game).toMatchObject({ streak: 0, bestStreak: 2, fastestWinMs: 4000, losses: 1 });
    });

    it("keeps a hidden achievement secret until it is unlocked", async () => {
        const before = await progressOf("ana", "chess");
        expect(before.achievements.filter((each) => each.secret)).toHaveLength(3);
        expect(JSON.stringify(before)).not.toMatch(/scholar|castleMate|underpromotion/);
        await recordMatch(result({ events: { "quick-mate": 1 } }));
        const after = await progressOf("ana", "chess");
        expect(after.achievements.filter((each) => each.secret)).toHaveLength(2);
        expect(JSON.stringify(after)).toContain("chess.scholar");
    });
});

describe("a sudoku", () => {
    const openSolo = (extra = {}) =>
        open(
            send({
                kind: "sudoku",
                play: true,
                guests: false,
                solo: true,
                rules: { difficulty: "expert", players: 4, daily: true },
                ...extra
            })
        );
    const names = () => state.db.arcadeAchievement.rows.map((row: any) => row.achievementId);

    /** Solves the opener's grid through the route, the first `hints` by hint. */
    async function solve(code: string, token: string, hints: number) {
        const shown: { view?: MatchView } = {};
        const stop = store.watchMatch(
            code,
            token,
            (event) => void (event.type === "view" && (shown.view = event.view)),
            () => {}
        );
        const table = shown.view!.sudoku!;
        // Everybody gets the same daily grid, so its answer is known here
        const values = generate(`daily:${dayOf(Date.now())}`, "expert").solution;
        // Slower than the cap on a seat's actions, whatever the machine
        const clock = vi.spyOn(Date, "now");
        let now = Date.now();
        let done = 0;
        for (const [cell, given] of table.given.entries()) {
            if (given) continue;
            clock.mockReturnValue((now += 1000));
            const action =
                done++ < hints
                    ? { type: "hint", cell }
                    : { type: "fill", cell, digit: values[cell] };
            const answer = await act(send({ token, action }), {
                params: Promise.resolve({ code })
            });
            expect(answer.status).toBe(200);
        }
        clock.mockRestore();
        stop?.();
    }

    it("played alone is held by the server and earns its achievements", async () => {
        state.together = false;
        const answer = await openSolo();
        expect(answer.status).toBe(200);
        const { code, token } = await answer.json();
        await solve(code, token, 0);
        await vi.waitFor(() =>
            expect(names()).toEqual(
                expect.arrayContaining(["sudoku.flawlessGrid", "sudoku.mastermind"])
            )
        );
        expect(state.db.arcadeMatchResult.rows[0]).toMatchObject({ outcome: "solo" });
    });

    it("solved by hints earns neither", async () => {
        const { code, token } = await (await openSolo()).json();
        await solve(code, token, 81);
        await vi.waitFor(() => expect(state.db.arcadeMatchResult.rows).toHaveLength(1));
        expect(names()).toEqual([]);
    });

    it("is the only game opened this way, and only for one", async () => {
        const computer = { level: "hard", name: "Computer" };
        for (const bad of [{ kind: "mines" }, { play: false }, { computer }, { level: 1 }])
            expect((await openSolo(bad)).status).toBe(400);
    });
});

describe("a browser", () => {
    it("has no route that takes a result", async () => {
        expect(Object.keys(progressRoute)).not.toContain("POST");
        const forged = { shared: true, outcome: "win", xp: 9999 };
        expect((await progressRoute.PUT(send(forged, "PUT"))).status).toBe(400);
        const opened = store.openMatch({
            kind: "three",
            ownerId: "ana",
            quiz: null,
            guests: false,
            playAs: "Ana"
        })!;
        const answer = await act(send({ token: opened.token, action: { type: "result" } }), {
            params: Promise.resolve({ code: opened.code })
        });
        expect(answer.status).toBe(400);
        expect(state.db.arcadeMatchResult.rows).toHaveLength(0);
    });
});

/** Two seats of a three-in-a-row, the first of which takes the top row. */
function play(record: store.MatchRecorder, second: string | undefined) {
    const match = store.openMatch({
        kind: "three",
        ownerId: "ana",
        quiz: null,
        guests: true,
        playAs: "Ana",
        record
    })!;
    const other = (store.joinByCode(match.code, "Bea", second) as { token: string }).token;
    const moves = [0, 3, 1, 4, 2];
    moves.forEach((move, turn) =>
        store.actInMatch(match.code, turn % 2 ? other : match.token, { type: "move", move })
    );
    return { ...match, other };
}

describe("a match the server holds", () => {
    it("records each account's own result when it ends", () => {
        const record = vi.fn(async (_: MatchResult) => undefined);
        play(record, "bea");
        const results = record.mock.calls.map(([each]) => each);
        expect(results.map((each) => [each.userId, each.outcome])).toEqual([
            ["ana", "win"],
            ["bea", "loss"]
        ]);
        expect(results[0]).toMatchObject({ mode: "online", opponent: "person" });
        expect(results[0]!.events.lightning).toBe(1);
        expect(results[0]!.matchId).toBe(results[1]!.matchId);
    });

    it("records nothing for a guest, or for one account in both seats", () => {
        const record = vi.fn(async (_: MatchResult) => undefined);
        play(record, undefined);
        expect(record.mock.calls.map(([each]) => [each.userId, each.opponent])).toEqual([
            ["ana", "guest"]
        ]);
        record.mockClear();
        play(record, "ana");
        expect(record).not.toHaveBeenCalled();
    });

    it("gives a rematch an id of its own", () => {
        const record = vi.fn(async (_: MatchResult) => undefined);
        const match = play(record, "bea");
        store.actInMatch(match.code, match.token, { type: "rematch" });
        // The other side starts the second round
        [0, 3, 1, 4, 2].forEach((move, turn) =>
            store.actInMatch(match.code, turn % 2 ? match.token : match.other, {
                type: "move",
                move
            })
        );
        expect(record).toHaveBeenCalledTimes(4);
        expect(new Set(record.mock.calls.map(([each]) => each.matchId)).size).toBe(2);
    });

    it("seats the computer for one person who may not play with others", async () => {
        state.together = false;
        const body = { kind: "three", play: true, guests: true };
        expect((await open(send(body))).status).toBe(403);
        const answer = await open(send({ ...body, computer: { level: "hard", name: "Computer" } }));
        const { code } = (await answer.json()) as { code: string };
        expect(store.matchInfo(code)).toEqual({ kind: "three", guests: false });
        expect(store.liveMatch(code)).not.toBeNull();
        expect(store.joinByCode(code, "Bea")).toBe("full");
    });
});

/** An account as the leaderboard's filter sees it. */
const account = (name: string, extra: object = {}) => ({
    name,
    bannedAt: null,
    arcadeProfile: null,
    blocking: [],
    blockedBy: [],
    friendshipsAsked: [],
    friendshipsReceived: [],
    orgMemberships: [],
    ownedOrgs: [],
    ...extra
});

describe("a leaderboard", () => {
    it("shows friends and colleagues, never another organization's people", async () => {
        const member = (orgId: string, restricted = false) => ({
            orgMemberships: [{ orgId, restricted }]
        });
        const people = {
            ana: account("Ana", member("acme")),
            colleague: account("Col", member("acme")),
            owner: account("Own", { ownedOrgs: [{ id: "acme" }] }),
            friend: account("Fri", {
                friendshipsReceived: [{ requesterId: "ana", status: "accepted" }]
            }),
            outsider: account("Out", member("globex")),
            restricted: account("Res", member("acme", true)),
            hidden: account("Hid", {
                ...member("acme"),
                arcadeProfile: { leaderboardHidden: true }
            }),
            blocked: account("Blo", { ...member("acme"), blockedBy: [{ blockerId: "ana" }] })
        };
        state.db.organizationMember.rows.push({ orgId: "acme", userId: "ana", restricted: false });
        for (const [userId, user] of Object.entries(people))
            state.db.arcadeGameProgress.rows.push({
                userId,
                user,
                game: "chess",
                xp: 10,
                wins: 0,
                played: 1
            });
        const board = await leaderboard("ana", "chess", null);
        expect(board.rows.map((row) => row.userId).sort()).toEqual([
            "ana",
            "colleague",
            "friend",
            "owner"
        ]);
        expect(board.next).toBeNull();
    });
});
