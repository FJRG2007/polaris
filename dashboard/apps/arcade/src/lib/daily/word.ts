/**
 * The scored boards of the word game: the word of the day, the same for
 * everybody per word language, and the words of challenges. Only the server
 * answers a guess, and an account gets one board per day and per challenge -
 * the attempt's primary key is what enforces it. Practice is a match like any
 * other and records nothing here.
 */

import { prisma } from "@polaris/db";
import * as rules from "../party/word/rules";
import { CODE_ALPHABET } from "../party/schema";
import { recordMatch } from "../progress/record";
import { randomBytes, randomUUID } from "node:crypto";
import { dayBefore, dayOf, streakShown } from "./day";
import { pickOne, seeded } from "../party/puzzle/seeded";

export const DAILY_GAME = "word";
/** Longer than a room's join code, so the two are never confused. */
export const CHALLENGE_LENGTH = 10;
const COMPARED = 20;

/** A day is written with dashes, which a code never holds. */
export const isChallenge = (key: string): boolean =>
    key.length === CHALLENGE_LENGTH && !key.includes("-");

export interface Attempt {
    readonly key: string;
    readonly lang: rules.Lang;
    readonly scores: readonly (readonly rules.Score[])[];
    readonly guesses: readonly string[];
    readonly over: boolean;
    readonly solved: boolean;
    readonly points: number;
    readonly durationMs: number;
    /** Only once the board is over. */
    readonly answer: string | null;
}

export interface Compared {
    readonly userId: string;
    readonly name: string;
    readonly you: boolean;
    readonly solved: boolean;
    readonly guesses: number;
    readonly durationMs: number;
}

interface Row {
    readonly key: string;
    readonly lang: string;
    readonly guesses: string[];
    readonly solved: boolean;
    readonly points: number;
    readonly durationMs: number;
    readonly finishedAt: Date | null;
}

export interface ChallengeFacts {
    readonly code: string;
    readonly lang: rules.Lang;
    readonly fromUserId: string;
}

const SECRET_KEY = "arcade.daily.secret";

/** This server's own secret for the day's word, made once and kept in the settings table, so the word cannot be
 *  worked out ahead of the day from the public code. Two servers racing to make it both end up with the stored one. */
async function dailySecret(): Promise<string> {
    const read = () => prisma.setting.findUnique({ where: { key: SECRET_KEY }, select: { value: true } });
    const held = await read();
    if (held) return held.value;
    try {
        await prisma.setting.create({ data: { key: SECRET_KEY, value: randomBytes(32).toString("hex") } });
    } catch {
        // Made by another server in the meantime: theirs is read below
    }
    const made = await read();
    if (!made) throw new Error("the daily word's secret could not be stored");
    return made.value;
}

/** The day's word in a language. */
export async function dailyAnswer(lang: rules.Lang, day: string): Promise<string> {
    return rules.dailyWord(lang, day, await dailySecret());
}

/** The word behind a board, or null for a challenge that does not exist. */
async function answerOf(key: string, lang: rules.Lang): Promise<string | null> {
    if (!isChallenge(key)) return dailyAnswer(lang, key);
    const challenge = await prisma.arcadeChallenge.findUnique({ where: { code: key } });
    return challenge ? pickOne(rules.WORDS[lang], seeded(`challenge.${challenge.seed}`)) : null;
}

function view(row: Row, answer: string): Attempt {
    const over = row.finishedAt !== null;
    return {
        key: row.key,
        lang: row.lang as rules.Lang,
        guesses: row.guesses,
        scores: row.guesses.map((guess) => rules.scoreGuess(answer, guess)),
        over,
        solved: row.solved,
        points: row.points,
        durationMs: row.durationMs,
        answer: over ? answer : null
    };
}

const find = (userId: string, key: string) =>
    prisma.arcadeWordAttempt.findUnique({ where: { userId_key: { userId, key } } });

export async function attemptOf(userId: string, key: string): Promise<Attempt | null> {
    const row = await find(userId, key);
    const answer = row && (await answerOf(key, row.lang as rules.Lang));
    return row && answer ? view(row, answer) : null;
}

export async function streakOf(userId: string, now = Date.now()): Promise<number> {
    const standing = await prisma.arcadeDailyStanding.findUnique({
        where: { userId_game: { userId, game: DAILY_GAME } }
    });
    return streakShown(standing, dayOf(now));
}

export async function challengeOf(code: string): Promise<ChallengeFacts | null> {
    const row = isChallenge(code)
        ? await prisma.arcadeChallenge.findUnique({ where: { code } })
        : null;
    return row ? { code, lang: row.lang as rules.Lang, fromUserId: row.fromUserId } : null;
}

export async function createChallenge(userId: string, lang: rules.Lang): Promise<string> {
    const code = [...randomBytes(CHALLENGE_LENGTH)]
        .map((byte) => CODE_ALPHABET[byte % CODE_ALPHABET.length])
        .join("");
    await prisma.arcadeChallenge.create({
        data: { code, game: DAILY_GAME, lang, seed: randomUUID(), fromUserId: userId }
    });
    return code;
}

/** Opens the account's one board for `key`, unless it already has it. */
export async function startAttempt(userId: string, key: string, lang: rules.Lang): Promise<void> {
    await prisma.arcadeWordAttempt.createMany({
        data: [{ userId, key, lang }],
        skipDuplicates: true
    });
}

export type GuessRefusal = rules.Refusal | "missing" | "closed" | "conflict";

/** One guess on an open board; the day's board closes with the day. */
export async function guessAttempt(
    userId: string,
    key: string,
    guess: string,
    now = Date.now()
): Promise<Attempt | GuessRefusal> {
    const row = await find(userId, key);
    if (!row) return "missing";
    if (row.finishedAt || (!isChallenge(key) && key !== dayOf(now))) return "closed";
    const lang = row.lang as rules.Lang;
    const answer = await answerOf(key, lang);
    if (!answer) return "missing";
    const scores = row.guesses.map((each) => rules.scoreGuess(answer, each));
    const why = rules.refusal(lang, row.guesses, scores, guess, { hard: false, listed: false });
    if (why) return why;
    const guesses = [...row.guesses, guess];
    const solved = guess === answer;
    const over = solved || guesses.length >= rules.TRIES;
    const next = {
        guesses,
        solved,
        points: solved ? rules.TRIES + 1 - guesses.length : 0,
        durationMs: over ? Math.max(0, now - row.startedAt.getTime()) : 0,
        finishedAt: over ? new Date(now) : null
    };
    const scored = over && !isChallenge(key);
    const saved = await prisma.$transaction(async (tx) => {
        // Only over the guesses just read, so two tabs never both spend a row
        const taken = await tx.arcadeWordAttempt.updateMany({
            where: { userId, key, finishedAt: null, guesses: { equals: row.guesses } },
            data: next
        });
        if (taken.count === 0) return false;
        if (!scored) return true;
        // The upsert locks the row until the totals are written
        const held = await tx.arcadeDailyStanding.upsert({
            where: { userId_game: { userId, game: DAILY_GAME } },
            create: { userId, game: DAILY_GAME, played: 1 },
            update: { played: { increment: 1 } }
        });
        const streak = !solved ? 0 : held.winDay === dayBefore(key) ? held.streak + 1 : 1;
        await tx.arcadeDailyStanding.update({
            where: { userId_game: { userId, game: DAILY_GAME } },
            data: {
                pointsBefore: held.points,
                points: held.points + next.points,
                lastDay: key,
                wins: held.wins + (solved ? 1 : 0),
                winDay: solved ? key : held.winDay,
                streak,
                bestStreak: Math.max(held.bestStreak, streak),
                bestGuesses: solved
                    ? Math.min(held.bestGuesses ?? guesses.length, guesses.length)
                    : held.bestGuesses
            }
        });
        return true;
    });
    if (!saved) return "conflict";
    // The day also counts toward XP and achievements, once per account
    if (scored)
        await recordMatch({
            matchId: rules.dailyMatchId(lang, key),
            userId,
            game: DAILY_GAME,
            mode: "online",
            opponent: "none",
            outcome: solved ? "win" : "loss",
            score: solved ? next.points : null,
            durationMs: next.durationMs,
            events: solved && guesses.length <= rules.SHARP_TRIES ? { sharp: 1 } : {}
        }).catch((error: unknown) => console.warn("arcade: progress not recorded", error));
    return view({ key, lang, ...next }, answer);
}

/**
 * Who finished a challenge, best first. Shown only to somebody who has finished
 * it, so nobody reads how hard it was before playing.
 */
export async function compare(userId: string, code: string): Promise<Compared[]> {
    const rows = await prisma.arcadeWordAttempt.findMany({
        where: {
            key: code,
            finishedAt: { not: null },
            user: {
                bannedAt: null,
                NOT: [
                    { blocking: { some: { blockedId: userId } } },
                    { blockedBy: { some: { blockerId: userId } } }
                ]
            }
        },
        orderBy: [{ points: "desc" }, { durationMs: "asc" }, { userId: "asc" }],
        take: COMPARED,
        select: {
            userId: true,
            solved: true,
            guesses: true,
            durationMs: true,
            user: { select: { name: true } }
        }
    });
    return rows.map((row) => ({
        userId: row.userId,
        name: row.user.name,
        you: row.userId === userId,
        solved: row.solved,
        guesses: row.guesses.length,
        durationMs: row.durationMs
    }));
}
