/**
 * What the run history asks the server for: one page, searched and narrowed
 * there. Shared so the screen, its address and the route agree on every value.
 * Every value is a string as it arrives in a query, so parsing twice is safe.
 */

import { z } from "zod";
import * as core from "@polaris/core";

/** "failures" and "active" group the statuses somebody usually looks for. */
export const RUN_STATUS_FILTERS = ["all", "failures", "active", ...core.RUN_STATUSES] as const;
export type RunStatusFilter = (typeof RUN_STATUS_FILTERS)[number];

export const RUN_MODE_FILTERS = ["live", "test", "all"] as const;
export type RunModeFilter = (typeof RUN_MODE_FILTERS)[number];

/** The core nodes that start a run. */
export const RUN_TRIGGER_TYPES = core.CORE_NODE_TYPES.filter(
    (type) => core.nodeRole(type) === "trigger"
);

const instant = z.union([z.literal(""), z.string().datetime()]).default("");

export const runPageQuerySchema = z
    .object({
        search: z.string().trim().max(120).default(""),
        /** Trigger types whose translated name matches the search, comma separated. */
        searchTriggers: z
            .string()
            .max(1000)
            .regex(/^[\w.,-]*$/)
            .default(""),
        automationId: z.union([z.literal(""), z.string().uuid()]).default(""),
        status: z.enum(RUN_STATUS_FILTERS).default("all"),
        mode: z.enum(RUN_MODE_FILTERS).default("live"),
        trigger: z
            .string()
            .max(100)
            .regex(/^[\w.-]*$/)
            .default(""),
        /** Queued at or after `from`, and before `to`. */
        from: instant,
        to: instant,
        cursor: z.string().max(120).default("")
    })
    .strict();
export type RunPageQuery = z.infer<typeof runPageQuerySchema>;
export type RunPageInput = z.input<typeof runPageQuerySchema>;
