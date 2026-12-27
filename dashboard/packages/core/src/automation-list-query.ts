/**
 * What the automations table asks the server for: one page, searched, narrowed
 * and ordered there. Shared so the screen and the server agree on every value.
 */

import { z } from "zod";

export const AUTOMATION_SORTS = ["updated", "name", "lastRun"] as const;
export type AutomationSort = (typeof AUTOMATION_SORTS)[number];

/** Live: published and on. Off: published and switched off. Draft: never published. */
export const AUTOMATION_STATES = ["all", "live", "off", "draft"] as const;
export type AutomationState = (typeof AUTOMATION_STATES)[number];

export const AUTOMATION_RESULTS = ["all", "succeeded", "failed", "never"] as const;
export type AutomationResult = (typeof AUTOMATION_RESULTS)[number];

export const AUTOMATION_PAGE_SIZE = 50;
/** The most one request reads; a refresh of a long list asks in these. */
export const AUTOMATION_PAGE_MAX = 200;
/** The most one bulk action takes. */
export const AUTOMATION_BULK_MAX = 500;

export const automationPageQuerySchema = z
    .object({
        search: z.string().trim().max(120).default(""),
        sort: z.enum(AUTOMATION_SORTS).default("updated"),
        direction: z.enum(["asc", "desc"]).default("desc"),
        state: z.enum(AUTOMATION_STATES).default("all"),
        result: z.enum(AUTOMATION_RESULTS).default("all"),
        /** "all", "none" (in no folder) or a folder's id. */
        folder: z.union([z.literal("all"), z.literal("none"), z.string().uuid()]).default("all"),
        tag: z.string().max(60).default(""),
        /** An app id: made by it, or using one of its nodes; "" for any. */
        app: z
            .string()
            .regex(/^([a-z][a-z0-9-]{0,39})?$/)
            .default(""),
        /** A trigger's node type, "" for any. */
        trigger: z
            .string()
            .max(100)
            .regex(/^([a-z][\w-]*(\.[\w-]+)+)?$/)
            .default(""),
        cursor: z.string().max(600).nullable().default(null),
        limit: z.number().int().min(1).max(AUTOMATION_PAGE_MAX).default(AUTOMATION_PAGE_SIZE)
    })
    .strict();
export type AutomationPageQuery = z.infer<typeof automationPageQuerySchema>;

const bulkIds = z.array(z.string().uuid()).min(1).max(AUTOMATION_BULK_MAX);

export const automationBulkSchema = z.discriminatedUnion("op", [
    z.object({ op: z.enum(["enable", "disable", "duplicate", "delete"]), ids: bulkIds }),
    z.object({ op: z.literal("move"), ids: bulkIds, folderId: z.string().uuid().nullable() })
]);
export type AutomationBulk = z.infer<typeof automationBulkSchema>;
