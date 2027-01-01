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
export const POINTER_PACES = ["instant", "smooth", "slow"] as const;

export const computerOpSchema = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("list_apps") }),
    z.object({ kind: z.literal("look"), app: appName.optional(), screen: z.boolean().optional(), image: z.boolean() }),
    z.object({ kind: z.literal("act"), step: computerActionSchema, image: z.boolean(), pointer: z.enum(POINTER_PACES).optional() }),
    z.object({ kind: z.literal("open_app"), app: appName, image: z.boolean() }),
    z.object({ kind: z.literal("point"), marks: z.array(computerMarkSchema).max(COMPUTER_CONTROL_LIMITS.marks) }),
    /** Acted on at once, ahead of any step waiting its turn. */
    z.object({ kind: z.literal("hold"), held: z.boolean() }),
    /** A new instruction: steps asked before it are not done. */
    z.object({ kind: z.literal("redirect") }),
    z.object({ kind: z.literal("stop") }),
    /** The apps this computer has an answer kept for, and forgetting one. */
    z.object({ kind: z.literal("grants") }),
    z.object({ kind: z.literal("revoke"), key: z.string().min(1).max(1_000) }),
    /** The turn is over: the computer is free for another task. */
    z.object({ kind: z.literal("end"), restore: z.boolean().optional() })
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
    /** A newer instruction replaced this step. */
    "redirected",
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

const offset = z.number().int().min(-20_000).max(40_000);

/** An element of the last look, placed in the pixels of its screenshot. */
const sceneElementSchema = z.object({
    id: elementId,
    role: z.string().max(40),
    name: z.string().max(200),
    box: z.tuple([offset, offset, offset, offset])
});

/** What the chat judges the next step on. */
export const computerSceneSchema = z.object({
    elements: z.array(sceneElementSchema).max(400),
    /** What has the keyboard. */
    focus: z.object({ role: z.string().max(40), name: z.string().max(200) }).nullable(),
    /** A browser whose address could not be read. */
    unknownSite: z.boolean()
});
export type ComputerScene = z.infer<typeof computerSceneSchema>;

export const computerAnswerSchema = z.discriminatedUnion("ok", [
    z.object({
        ok: z.literal(true),
        /** The apps, or the window's elements. Somebody else's text. */
        text: z.string().max(COMPUTER_CONTROL_LIMITS.textChars),
        app: z.string().max(200).optional(),
        scene: computerSceneSchema.optional(),
        grants: z.array(z.object({ key: z.string().max(1_000), name: z.string().max(200), answer: z.enum(["always", "deny"]) })).max(500).optional(),
        image: z
            .object({
                data: z.string().max(COMPUTER_CONTROL_LIMITS.imageChars).regex(/^[A-Za-z0-9+/]*={0,2}$/),
                width: coordinate,
                height: coordinate
            })
            .optional()
    }),
    z.object({
        ok: z.literal(false),
        code: z.enum(COMPUTER_REFUSALS),
        app: z.string().max(200).optional(),
        /** Characters already typed when typing stopped halfway. */
        typed: z.number().int().min(0).optional()
    })
]);
export type ComputerAnswer = z.infer<typeof computerAnswerSchema>;
