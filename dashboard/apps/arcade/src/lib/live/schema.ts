/** What a screen may send the real-time rooms: nothing else is read. */

import { z } from "zod";
import { LIVE_KINDS } from "./types";

export const roomCodeSchema = z.string().regex(/^\d{6}$/);
const way = z.number().finite().min(-1).max(1);

export const createSchema = z
    .object({ kind: z.enum(LIVE_KINDS), rules: z.record(z.string(), z.unknown()) })
    .strict();

export const joinSchema = z.object({ hunter: z.boolean().optional() }).strict();

export const inputSchema = z
    .object({
        token: z.string().regex(/^[0-9a-f]{32}$/),
        seq: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
        x: way.optional(),
        y: way.optional(),
        split: z.boolean().optional(),
        eject: z.boolean().optional(),
        dir: z.number().int().min(0).max(3).optional(),
        again: z.boolean().optional(),
        ping: z.boolean().optional()
    })
    .strict();
