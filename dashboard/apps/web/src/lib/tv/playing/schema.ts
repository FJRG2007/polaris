/** What a Polaris TV says is playing on it, and what it may be told back. */

import { z } from "zod";

/** A JPEG of a few hundred pixels; a TV sends nothing larger. */
export const ARTWORK_MAX_CHARS = 200_000;
/** The longest position or duration taken, in milliseconds (a week). */
const MAX_MS = 7 * 24 * 60 * 60 * 1000;

export const TV_PLAYBACK_ACTIONS = ["play", "pause", "seek", "stop"] as const;

const milliseconds = z.number().int().min(0).max(MAX_MS);
const text = z.string().trim().max(300);
const app = z.string().trim().min(1).max(200);

export const sessionSchema = z.object({
    app,
    appName: text,
    title: text,
    subtitle: text,
    state: z.enum(["playing", "paused", "buffering"]),
    positionMs: milliseconds.nullable(),
    durationMs: milliseconds.nullable(),
    speed: z.number().finite().min(-32).max(32),
    /** How old the position already was when this was sent. */
    ageMs: milliseconds,
    actions: z.array(z.enum(TV_PLAYBACK_ACTIONS)).max(TV_PLAYBACK_ACTIONS.length),
    /** Names the picture; the picture itself comes only when asked for. */
    artworkId: z
        .string()
        .regex(/^[a-f0-9]{8,64}$/)
        .nullable(),
    artwork: z
        .string()
        .max(ARTWORK_MAX_CHARS)
        .regex(/^[A-Za-z0-9+/]+={0,2}$/)
        .nullish()
});
export type TvSession = z.infer<typeof sessionSchema>;

export const reportSchema = z.object({ session: sessionSchema.nullable() });

/** What somebody asks of what is playing. `app` keeps a late command off whatever came after. */
export const commandSchema = z.discriminatedUnion("name", [
    z.object({ name: z.literal("play"), app }),
    z.object({ name: z.literal("pause"), app }),
    z.object({ name: z.literal("stop"), app }),
    z.object({ name: z.literal("seek"), app, positionMs: milliseconds }),
    z.object({
        name: z.literal("skip"),
        app,
        deltaMs: z.number().int().min(-600_000).max(600_000)
    })
]);
export type TvPlaybackCommand = z.infer<typeof commandSchema>;
