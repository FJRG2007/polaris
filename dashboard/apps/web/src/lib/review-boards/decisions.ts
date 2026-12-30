/**
 * The decision log: what the person asked for, and what the agent decided on
 * its own, each tied to the event of the agent's trace it came from.
 */

import { z } from "zod";

export const decisionSchema = z
    .object({
        kind: z.enum(["requirement", "decision"]),
        text: z.string().trim().min(1).max(1000),
        /** Why, for a decision the agent took. */
        reason: z.string().max(2000).optional(),
        traceId: z.string().max(200).optional(),
        eventId: z.string().max(200).optional()
    })
    .strict();

export type Decision = z.infer<typeof decisionSchema>;
