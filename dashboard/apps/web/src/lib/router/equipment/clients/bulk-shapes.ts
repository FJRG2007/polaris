/**
 * What can be asked of several devices at once, as the screen sends it.
 * Shared by the screen and the server.
 */

import { z } from "zod";
import { macOf } from "./merge";
import { timeoutSchema } from "./shapes";

/** The most devices one request takes. */
export const MAX_SELECTED = 5000;

const macsSchema = z
    .array(
        z
            .string()
            .transform((value) => macOf(value) ?? "")
            .refine((value) => value !== "", "badMac")
    )
    .min(1, "required")
    .max(MAX_SELECTED)
    .transform((list) => [...new Set(list)]);

export const bulkActionSchema = z.discriminatedUnion("type", [
    z.object({ type: z.literal("block"), blocked: z.boolean() }),
    z.object({ type: z.literal("timeout"), minutes: timeoutSchema.nullable() }),
    z.object({ type: z.literal("kick") }),
    z.object({
        type: z.literal("fixed"),
        fixed: z.boolean(),
        allowFiltering: z.boolean().default(false)
    }),
    z.object({ type: z.literal("policy"), policyId: z.string().uuid().nullable() }),
    z.object({ type: z.literal("access"), decision: z.enum(["approve", "deny"]) }),
    z.object({ type: z.literal("forget") })
]);
export type BulkAction = z.input<typeof bulkActionSchema>;

export const bulkSchema = z.object({
    routerId: z.string().uuid(),
    macs: macsSchema,
    action: bulkActionSchema
});

export const selectionSchema = z.object({ routerId: z.string().uuid(), macs: macsSchema });
