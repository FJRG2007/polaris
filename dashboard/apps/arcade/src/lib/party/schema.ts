/** The shapes both sides check: a quiz as it is saved, a nickname, a join code
 *  and every action a player or host can send. */

import { z } from "zod";
import { BOARD_KINDS } from "./boards/types";
import { RACE_KINDS } from "./race/types";
import { inkSchema } from "./draw/ink";
import { MAX_CUSTOM_WORDS } from "./draw/options";
import { MEMORY_POWERS } from "./memory/rules";
import { MAX_BINGO_PLAYERS, MAX_CARDS } from "./bingo/rules";
import { MAX_SHIPS, SEA_SIZE, WEAPONS } from "./rules/sea";

export const PARTY_KINDS = [
    "quiz",
    "trivia",
    "three",
    "four",
    "sea",
    "chess",
    "shed",
    "brisca",
    "chinchon",
    ...BOARD_KINDS,
    ...RACE_KINDS,
    "memory",
    "mines",
    "word",
    "reaction",
    "draw",
    "bingo",
    "dominoes",
    "pool"
] as const;
export type PartyKind = (typeof PARTY_KINDS)[number];

export const MAX_QUESTIONS = 40;
export const MAX_QUIZ_PLAYERS = 200;
export const MAX_LOCAL_PLAYERS = 8;
export const QUESTION_SECONDS = [10, 20, 30, 60, 90, 120] as const;
/** A question's image as a data URL, shrunk by the editor to stay under this. */
export const MAX_IMAGE_CHARS = 140_000;

const imageSchema = z
    .string()
    .max(MAX_IMAGE_CHARS)
    .regex(/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/);

export const questionSchema = z
    .object({
        text: z.string().trim().min(1).max(200),
        options: z.array(z.string().trim().min(1).max(80)).min(2).max(4),
        correct: z.array(z.number().int().min(0).max(3)).min(1).max(4),
        seconds: z.number().int().min(5).max(120),
        image: imageSchema.nullable()
    })
    .strict()
    .refine(
        (question) =>
            new Set(question.correct).size === question.correct.length &&
            question.correct.every((index) => index < question.options.length),
        { path: ["correct"] }
    );

export const quizSchema = z
    .object({
        title: z.string().trim().min(1).max(80),
        questions: z.array(questionSchema).min(1).max(MAX_QUESTIONS)
    })
    .strict();

export type Question = z.infer<typeof questionSchema>;
export type Quiz = z.infer<typeof quizSchema>;

// Control and invisible formatting characters, which would let a name hide or
// reorder the text around it
const UNPRINTABLE = /[\p{Cc}\p{Cf}]/gu;

export function normalizeNickname(raw: string): string {
    return raw.replace(UNPRINTABLE, "").replace(/\s+/g, " ").trim();
}

export const nicknameSchema = z
    .string()
    .max(64)
    .transform(normalizeNickname)
    .pipe(z.string().min(1).max(20));

/** Crockford base32: no I, L, O or U, so a code read aloud has one spelling. */
export const CODE_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
export const CODE_LENGTH = 6;

export function normalizeCode(raw: string): string {
    return raw.trim().toUpperCase().replace(/[\s-]/g, "").replace(/[IL]/g, "1").replace(/O/g, "0");
}

export const codeSchema = z
    .string()
    .max(32)
    .transform(normalizeCode)
    .pipe(z.string().regex(new RegExp(`^[${CODE_ALPHABET}]{${CODE_LENGTH}}$`)));

/** A seat's color as asked for; each game refuses one it does not have. */
export const colorWishSchema = z.union([z.number().int().min(0).max(31), z.literal("random")]);

/** A board game's time per player, in minutes; 0 is no clock. */
export const CLOCK_MINUTES = [0, 1, 3, 5] as const;

export const REACTIONS = ["laugh", "wow", "clap", "sad", "fire", "heart"] as const;
export type Reaction = (typeof REACTIONS)[number];

export const MAX_CHAT_CHARS = 120;

/** A chat line as plain text, cleaned the way a nickname is. */
export const chatTextSchema = z
    .string()
    .max(MAX_CHAT_CHARS * 4)
    .transform(normalizeNickname)
    .pipe(z.string().min(1).max(MAX_CHAT_CHARS));

/** A word of the host's own for the drawing game: letters, spaces and hyphens. */
export const drawWordSchema = z
    .string()
    .max(60)
    .transform(normalizeNickname)
    .pipe(z.string().regex(/^\p{L}[\p{L}\p{M} -]{0,28}\p{L}$/u));

const seaCell = z
    .number()
    .int()
    .min(0)
    .max(SEA_SIZE * SEA_SIZE - 1);

const shipSchema = z
    .object({ cell: seaCell, length: z.number().int().min(1).max(5), horizontal: z.boolean() })
    .strict();

export const actionSchema = z.discriminatedUnion("type", [
    z.object({ type: z.literal("start") }).strict(),
    z
        .object({
            type: z.literal("next"),
            /** The step the host was looking at: one that has moved on is refused. */
            phase: z.enum(["question", "reveal"]),
            index: z
                .number()
                .int()
                .min(0)
                .max(MAX_QUESTIONS - 1)
        })
        .strict(),
    z.object({ type: z.literal("rematch") }).strict(),
    /** Throws the dice of a race game: the server decides what they show. */
    z.object({ type: z.literal("roll") }).strict(),
    z.object({ type: z.literal("resign") }).strict(),
    // The language the words or questions are in, apart from the interface's
    z.object({ type: z.literal("language"), language: z.enum(["auto", "en", "es"]) }).strict(),
    z.object({ type: z.literal("ready") }).strict(),
    /** Picks the sender's own color, or a random one, for the next round. */
    z.object({ type: z.literal("color"), color: colorWishSchema }).strict(),
    /** What a card game's player does. */
    z
        .object({
            type: z.literal("card"),
            do: z.enum(["play", "draw", "pass", "take", "challenge", "call", "catch", "next", "swap", "sing", "close"]),
            card: z.number().int().min(0).max(255).optional(),
            color: z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)]).optional(),
            target: z.number().int().min(0).max(15).optional()
        })
        .strict(),
    z.object({ type: z.literal("leave") }).strict(),
    z.object({ type: z.literal("kick"), playerId: z.string().min(1).max(64) }).strict(),
    z.object({ type: z.literal("answer"), choice: z.number().int().min(0).max(3) }).strict(),
    // What the number means is each game's own; its rules refuse what they did not offer
    z
        .object({
            type: z.literal("move"),
            move: z.number().int().min(0).max(4095),
            /** What a chess pawn becomes on the last rank. */
            promotion: z.enum(["q", "r", "b", "n"]).optional()
        })
        .strict(),
    /** What a chess side does besides moving. */
    z
        .object({
            type: z.literal("chess"),
            do: z.enum([
                "resign",
                "offerDraw",
                "acceptDraw",
                "declineDraw",
                "askTakeback",
                "acceptTakeback",
                "declineTakeback"
            ])
        })
        .strict(),
    /** The host sets a match up between games; checked against the game's own. */
    z
        .object({
            type: z.literal("rules"),
            rules: z.record(
                z.string().max(40),
                z.union([z.string().max(20), z.number().int(), z.boolean()])
            )
        })
        .strict(),
    z
        .object({ type: z.literal("place"), ships: z.array(shipSchema).min(1).max(MAX_SHIPS) })
        .strict(),
    z
        .object({
            type: z.literal("shoot"),
            cell: seaCell,
            /** A plain shot where left out. */
            weapon: z.enum(WEAPONS).optional(),
            /** A torpedo's way: along the row, or down the column. */
            horizontal: z.boolean().optional()
        })
        .strict(),
    z
        .object({
            type: z.literal("clock"),
            minutes: z.union([z.literal(0), z.literal(1), z.literal(3), z.literal(5)])
        })
        .strict(),
    /** Turns a memory card over. */
    z.object({ type: z.literal("flip"), card: z.number().int().min(0).max(63) }).strict(),
    z
        .object({
            type: z.literal("power"),
            power: z.enum(MEMORY_POWERS),
            /** The card a peek looks at. */
            card: z.number().int().min(0).max(63).optional()
        })
        .strict(),
    /** Digs, chords or marks a cell of a minefield. */
    z
        .object({
            type: z.literal("dig"),
            cell: z.number().int().min(0).max(719),
            do: z.enum(["open", "mark", "chord"])
        })
        .strict(),
    /** A five-letter guess; the game's rules hold the letters of its language. */
    z
        .object({
            type: z.literal("guess"),
            word: z
                .string()
                .max(16)
                .transform((raw) => raw.trim().toLowerCase())
                .pipe(z.string().regex(/^[a-z\u00f1]{5}$/))
        })
        .strict(),
    /** Starts a player's own signal. */
    z.object({ type: z.literal("arm") }).strict(),
    /** A press at a signal: the screen's own time, or null for an early one. */
    z
        .object({
            type: z.literal("tap"),
            round: z.number().int().min(0).max(31),
            ms: z.number().int().min(0).max(10_000).nullable()
        })
        .strict(),
    /** The drawer takes one of the words offered. */
    z.object({ type: z.literal("pick"), choice: z.number().int().min(0).max(3) }).strict(),
    /** What the drawer adds to the canvas, or takes off it. */
    z
        .object({
            type: z.literal("ink"),
            turn: z.number().int().min(1).max(10_000),
            change: inkSchema
        })
        .strict(),
    /** The host's own words to draw. */
    z
        .object({ type: z.literal("words"), words: z.array(drawWordSchema).max(MAX_CUSTOM_WORDS) })
        .strict(),
    /** What a bingo player or its caller does. */
    z
        .object({
            type: z.literal("bingo"),
            do: z.enum(["cards", "begin", "mark", "claim", "pause", "resume"]),
            /** How many cards to be dealt, afresh. */
            count: z.number().int().min(1).max(MAX_CARDS).optional(),
            /** The card claimed with. */
            card: z
                .number()
                .int()
                .min(0)
                .max(MAX_CARDS - 1)
                .optional(),
            number: z.number().int().min(1).max(90).optional(),
            /** Whose cards, on one shared device. */
            seat: z
                .number()
                .int()
                .min(0)
                .max(MAX_BINGO_PLAYERS - 1)
                .optional()
        })
        .strict(),
    /** A dominoes turn, or dealing the next round. */
    z
        .object({
            type: z.literal("domino"),
            do: z.enum(["play", "draw", "pass", "next"]),
            tile: z.number().int().min(0).max(27).optional(),
            end: z.enum(["left", "right"]).optional()
        })
        .strict(),
    /** A pool shot: only what the player did, never where the balls end. */
    z
        .object({
            type: z.literal("pool"),
            angle: z.number().int().min(0).max(359_999),
            power: z.number().int().min(1).max(100),
            side: z.number().int().min(-100).max(100),
            follow: z.number().int().min(-100).max(100),
            x: z.number().int().min(0).max(2000).optional(),
            y: z.number().int().min(0).max(1000).optional()
        })
        .strict(),
    z.object({ type: z.literal("chat"), text: chatTextSchema }).strict(),
    z.object({ type: z.literal("react"), reaction: z.enum(REACTIONS) }).strict(),
    /** The host fills the empty seat of a board game with the computer. */
    z
        .object({
            type: z.literal("computer"),
            level: z.enum(["easy", "hard"]),
            name: z.string().trim().min(1).max(40)
        })
        .strict()
]);

export type Action = z.infer<typeof actionSchema>;
