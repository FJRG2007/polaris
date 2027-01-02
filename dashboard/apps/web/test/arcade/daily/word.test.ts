/** The word of the day and challenges: one board an account per day held by the
 *  server, its streak, the rankings' query and the card a challenge sends. */

import { fakeDb } from "../progress/fake-db";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ db: {} as Record<string, any> }));

vi.mock("@polaris/db", () => ({
    prisma: new Proxy({}, { get: (_, key: string) => state.db[key] })
}));
vi.mock("@polaris/app-host", () => ({ host: {} }));

import * as daily from "../../../../arcade/src/lib/daily/word";
import { dailyWord, WORDS } from "../../../../arcade/src/lib/party/word/rules";
import { arcadeExtension } from "../../../../arcade/src/lib/arcade-extension";
import { CURSOR, leaderboard } from "../../../../arcade/src/lib/progress/leaderboard";

const DAY = "2030-01-15";
const NOW = Date.parse(`${DAY}T12:00:00Z`);
let answer = "";
let misses: string[] = [];

beforeEach(async () => {
    state.db = fakeDb();
    answer = await daily.dailyAnswer("en", DAY);
    misses = WORDS.en.filter((word) => word !== answer).slice(0, 6);
});

describe("the day's board", () => {
    it("is one an account: asked again it keeps its guesses, and once over it stays over", async () => {
        await daily.startAttempt("ana", DAY, "en");
        await daily.guessAttempt("ana", DAY, misses[0]!, NOW);
        // Another tab, even in the other language
        await daily.startAttempt("ana", DAY, "es");
        expect(await daily.attemptOf("ana", DAY)).toMatchObject({
            lang: "en",
            guesses: [misses[0]],
            answer: null
        });
        expect(await daily.guessAttempt("ana", DAY, answer, NOW)).toMatchObject({
            over: true,
            solved: true,
            points: 5,
            answer
        });
        expect(await daily.guessAttempt("ana", DAY, misses[1]!, NOW)).toBe("closed");
        expect(state.db.arcadeWordAttempt.rows).toHaveLength(1);
        expect(state.db.arcadeDailyStanding.rows[0]).toMatchObject({
            points: 5,
            wins: 1,
            streak: 1,
            winDay: DAY
        });
        expect(state.db.arcadeMatchResult.rows).toHaveLength(1);
    });

    it("closes with the day, and takes no guess on a board never opened", async () => {
        expect(await daily.guessAttempt("ana", DAY, answer, NOW)).toBe("missing");
        await daily.startAttempt("ana", DAY, "en");
        const tomorrow = NOW + 86_400_000;
        expect(await daily.guessAttempt("ana", DAY, answer, tomorrow)).toBe("closed");
    });

    it("counts days in a row won, and lets a missed day break them", async () => {
        const win = async (day: string) => {
            await daily.startAttempt("ana", day, "en");
            await daily.guessAttempt("ana", day, await daily.dailyAnswer("en", day), Date.parse(day));
        };
        await win("2030-01-14");
        await win("2030-01-15");
        expect(await daily.streakOf("ana", NOW)).toBe(2);
        expect(await daily.streakOf("ana", NOW + 2 * 86_400_000)).toBe(0);
    });
});

describe("a challenge", () => {
    it("is sent as a card that opens the same word, and scores nothing", async () => {
        const code = await daily.createChallenge("ana", "en");
        expect(code).toMatch(/^[0-9A-Z]{10}$/);
        expect(await arcadeExtension.partyMatch!(code, "en-US")).toMatchObject({
            ownerId: "ana",
            path: `/games/five-keys?challenge=${code}`,
            permissions: ["arcade.open"]
        });
        const words: string[] = [];
        for (const userId of ["ana", "bea"]) {
            await daily.startAttempt(userId, code, "en");
            let played = await daily.guessAttempt(userId, code, misses[0]!, NOW);
            for (const word of misses.slice(1))
                if (typeof played === "object" && !played.over)
                    played = await daily.guessAttempt(userId, code, word, NOW);
            words.push((played as daily.Attempt).answer!);
        }
        expect(words[0]).toBe(words[1]);
        expect(state.db.arcadeDailyStanding.rows).toHaveLength(0);
        expect(state.db.arcadeMatchResult.rows).toHaveLength(0);
    });
});

describe("the rankings", () => {
    it("asks for one page of the people seen, ordered, and resumes after its last row", async () => {
        const asked = vi.fn(async (_query: any) => []);
        state.db.arcadeWordAttempt.findMany = asked;
        const cursor = "20:4:900:00000000-0000-4000-8000-000000000001";
        expect(cursor).toMatch(CURSOR);
        await leaderboard("ana", "word", cursor, "today", NOW);
        const query = asked.mock.calls[0]![0];
        expect(query.take).toBe(21);
        expect(query.orderBy).toEqual([
            { points: "desc" },
            { durationMs: "asc" },
            { userId: "asc" }
        ]);
        expect(query.where.key).toBe(DAY);
        const [seen, after] = query.where.AND;
        expect(seen.OR[0]).toEqual({ userId: "ana" });
        expect(seen.OR[1].user.NOT).toContainEqual({
            arcadeProfile: { is: { leaderboardHidden: true } }
        });
        expect(after.OR[0]).toEqual({ points: { lt: 4 } });
    });
});


describe("the day's word", () => {
    it("depends on this server's own secret, made once and kept", async () => {
        const word = await daily.dailyAnswer("en", DAY);
        expect(state.db.setting.rows).toHaveLength(1);
        const secret = state.db.setting.rows[0].value;
        expect(secret).toMatch(/^[0-9a-f]{64}$/);
        expect(word).toBe(dailyWord("en", DAY, secret));
        expect(await daily.dailyAnswer("en", DAY)).toBe(word);
    });
});
