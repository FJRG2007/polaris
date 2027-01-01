/** The shapes both sides check: a quiz as it is saved, a nickname, a join code
 *  and every action a player or host can send. */

import { z } from "zod";
import { EXTRA_KINDS } from "./extra";
import { BOARD_KINDS } from "./boards/types";
import { WHEEL_MODES } from "./wheel/options";
import { segmentsSchema } from "./wheel/segments";
import { sentenceSchema, sketchSchema } from "./telephone/limits";
import { RACE_KINDS } from "./race/types";
import { MEMORY_POWERS } from "./memory/rules";
import { MAX_SHIPS, SEA_SIZE, WEAPONS } from "./rules/sea";

export const PARTY_KINDS = [
    "quiz",
    "trivia",
    "three",
    "four",
    "sea",
    "chess",
    "shed",
    ...BOARD_KINDS,
    ...RACE_KINDS,
    "memory",
    "mines",
    ...EXTRA_KINDS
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
    z.object({ type: z.literal("ready") }).strict(),
    /** Picks the sender's own color, or a random one, for the next round. */
    z.object({ type: z.literal("color"), color: colorWishSchema }).strict(),
    /** What a card game's player does. */
    z
        .object({
            type: z.literal("card"),
            do: z.enum(["play", "draw", "pass", "take", "challenge", "call", "catch", "next"]),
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
        .object({ type: z.literal("rules"), rules: z.record(z.string(), z.string().max(20)) })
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
    /** A sentence of Scribble Chain: saved as typed, and handed in once done. */
    z
        .object({
            type: z.literal("tell"),
            step: z.number().int().min(0).max(15),
            text: sentenceSchema,
            done: z.boolean()
        })
        .strict(),
    z
        .object({
            type: z.literal("sketch"),
            step: z.number().int().min(0).max(15),
            ops: sketchSchema,
            done: z.boolean()
        })
        .strict(),
    /** The host turns a page, or closes a vote or a round. */
    z.object({ type: z.literal("advance"), at: z.number().int().min(0).max(999) }).strict(),
    z
        .object({
            type: z.literal("like"),
            book: z.number().int().min(0).max(15),
            page: z.number().int().min(0).max(15)
        })
        .strict(),
    z.object({ type: z.literal("favorite"), book: z.number().int().min(0).max(15) }).strict(),
    z.object({ type: z.literal("open"), book: z.number().int().min(0).max(15) }).strict(),
    z.object({ type: z.literal("vote"), player: z.string().min(1).max(64) }).strict(),
    z
        .object({
            type: z.literal("guess"),
            higher: z.boolean(),
            /** The call being made, so a second press is not a second guess. */
            at: z.number().int().min(0).max(999)
        })
        .strict(),
    z.object({ type: z.literal("spin") }).strict(),
    /** The host sets what is on the wheel. */
    z
        .object({
            type: z.literal("wheel"),
            segments: segmentsSchema,
            mode: z.enum(WHEEL_MODES)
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
