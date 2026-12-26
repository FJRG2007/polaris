/** What is playing on a television, as the panel draws it. Client-safe. */

import { z } from "zod";

/** How far the back and forward buttons move. */
export const SKIP_MS = 10_000;

export const nowPlayingQuerySchema = z.object({
    deviceId: z.string().trim().min(1).max(200),
    /** The picture the screen already holds, so it is not sent again. */
    artworkId: z
        .string()
        .regex(/^[a-f0-9]{8,64}$/)
        .nullable()
});

const app = z.string().min(1).max(200);
export const nowPlayingCommandSchema = z.discriminatedUnion("name", [
    z.object({ name: z.literal("play"), app }),
    z.object({ name: z.literal("pause"), app }),
    z.object({ name: z.literal("stop"), app }),
    z.object({
        name: z.literal("seek"),
        app,
        positionMs: z.number().int().min(0).max(604_800_000)
    }),
    z.object({
        name: z.literal("skip"),
        app,
        deltaMs: z
            .number()
            .int()
            .refine((delta) => Math.abs(delta) === SKIP_MS)
    })
]);
export type NowPlayingCommand = z.infer<typeof nowPlayingCommandSchema>;

export interface NowPlaying {
    readonly app: string;
    readonly appName: string;
    readonly title: string;
    readonly subtitle: string;
    readonly state: "playing" | "paused" | "buffering";
    /** Where it was when this was answered. */
    readonly positionMs: number | null;
    readonly durationMs: number | null;
    readonly speed: number;
    readonly actions: readonly ("play" | "pause" | "seek" | "stop")[];
    readonly artworkId: string | null;
    /** The picture, only when the screen did not hold `artworkId` yet. */
    readonly artwork: string | null;
}

/** Where it is now, `elapsedMs` after it was answered. */
export function positionAt(playing: NowPlaying, elapsedMs: number): number | null {
    if (playing.positionMs === null) return null;
    if (playing.state !== "playing") return playing.positionMs;
    const moved = playing.positionMs + elapsedMs * playing.speed;
    return Math.round(Math.max(0, Math.min(moved, playing.durationMs ?? moved)));
}

/** "4:05" or "1:02:09". */
export function clockText(ms: number): string {
    const total = Math.max(0, Math.floor(ms / 1000));
    const seconds = String(total % 60).padStart(2, "0");
    const minutes = Math.floor(total / 60) % 60;
    const hours = Math.floor(total / 3600);
    return hours
        ? `${hours}:${String(minutes).padStart(2, "0")}:${seconds}`
        : `${minutes}:${seconds}`;
}
