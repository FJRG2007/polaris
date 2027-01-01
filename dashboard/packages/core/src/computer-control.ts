/**
 * What Polar asks a paired computer to do on its screen, and what comes back.
 *
 * The server only ever asks. Whether the computer may be used at all, and which
 * apps, is decided on the computer (`clients/desktop/src/main/computer-control`),
 * which refuses with one of `COMPUTER_REFUSALS`.
 */

import { z } from "zod";

export const COMPUTER_CONTROL_LIMITS = {
    /** Characters of the element list of one look. */
    textChars: 40_000,
    /** Characters of one screenshot in base64; a frame is at most 1 MiB. */
    imageChars: 800_000,
    /** Characters one action may type. */
    typeChars: 4_000,
    /** Marks drawn on the screen at once. */
    marks: 20,
    /** Points of one freehand mark. */
    points: 200,
    waitMs: 10_000
} as const;

const coordinate = z.number().int().min(0).max(20_000);
const point = z.object({ x: coordinate, y: coordinate });
/** An element's short id from the last look, like `e12`. */
const elementId = z.string().regex(/^e\d{1,4}$/);
const appName = z.string().trim().min(1).max(200);

export const COMPUTER_ACTIONS = ["click", "double_click", "right_click", "drag", "scroll", "type", "keys", "wait"] as const;

export const computerActionSchema = z.object({
    action: z.enum(COMPUTER_ACTIONS),
    element: elementId.optional(),
    x: coordinate.optional(),
    y: coordinate.optional(),
    toX: coordinate.optional(),
    toY: coordinate.optional(),
    text: z.string().max(COMPUTER_CONTROL_LIMITS.typeChars).optional(),
    /** A key or a chord, like `enter` or `ctrl+s`. */
    keys: z.string().max(60).optional(),
    direction: z.enum(["up", "down", "left", "right"]).optional(),
    amount: z.number().int().min(1).max(20).optional(),
    ms: z.number().int().min(0).max(COMPUTER_CONTROL_LIMITS.waitMs).optional()
});
export type ComputerAction = z.infer<typeof computerActionSchema>;

const markText = z.string().max(200).optional();

/** Something drawn over the screen to point it out, in the pixels of the last look. */
export const computerMarkSchema = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("arrow"), from: point, to: point, text: markText }),
    z.object({ kind: z.literal("box"), at: point, width: coordinate, height: coordinate, text: markText }),
    z.object({ kind: z.literal("highlight"), at: point, width: coordinate, height: coordinate, text: markText }),
    z.object({ kind: z.literal("draw"), points: z.array(point).min(2).max(COMPUTER_CONTROL_LIMITS.points) }),
    z.object({ kind: z.literal("text"), at: point, text: z.string().min(1).max(200) })
]);
export type ComputerMark = z.infer<typeof computerMarkSchema>;

/** One step asked of a computer. `image` is whether the model can see. */
export const computerOpSchema = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("list_apps") }),
    z.object({ kind: z.literal("look"), app: appName.optional(), screen: z.boolean().optional(), image: z.boolean() }),
    z.object({ kind: z.literal("act"), step: computerActionSchema, image: z.boolean() }),
    z.object({ kind: z.literal("open_app"), app: appName, image: z.boolean() }),
    z.object({ kind: z.literal("point"), marks: z.array(computerMarkSchema).max(COMPUTER_CONTROL_LIMITS.marks) }),
    /** The turn is over: the computer is free for another task. */
    z.object({ kind: z.literal("end") })
]);
export type ComputerOp = z.infer<typeof computerOpSchema>;

export const COMPUTER_REFUSALS = [
    /** Not turned on at that computer. */
    "off",
    /** The person said no to this app. */
    "denied",
    /** An app that is never available. */
    "protected",
    /** Another task holds the computer. */
    "busy",
    /** The person pressed Stop. */
    "stopped",
    "locked",
    /** The person is using the mouse or keyboard. */
    "paused",
    /** The element or point is not in the last look. */
    "stale",
    "password",
    "unsupported",
    "failed"
] as const;
export type ComputerRefusal = (typeof COMPUTER_REFUSALS)[number];

export const computerAnswerSchema = z.discriminatedUnion("ok", [
    z.object({
        ok: z.literal(true),
        /** The apps, or the window's elements. Somebody else's text. */
        text: z.string().max(COMPUTER_CONTROL_LIMITS.textChars),
        app: z.string().max(200).optional(),
        image: z
            .object({
                data: z.string().max(COMPUTER_CONTROL_LIMITS.imageChars).regex(/^[A-Za-z0-9+/]*={0,2}$/),
                width: coordinate,
                height: coordinate
            })
            .optional()
    }),
    z.object({ ok: z.literal(false), code: z.enum(COMPUTER_REFUSALS), app: z.string().max(200).optional() })
]);
export type ComputerAnswer = z.infer<typeof computerAnswerSchema>;
