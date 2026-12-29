/**
 * Every shape that crosses into the backup engine from outside, and the selector
 * that gives a protected thing its identity.
 *
 * One module so the client form and the server action validate against the same
 * object rather than two that drift. Nothing here touches the database: these
 * are the checks a value passes before anything is done with it.
 */

import { z } from "zod";
import { APP_RESOURCE_KIND, isCoreResourceKind, RESOURCE_KINDS, type ResourceKind } from "./kinds";
import { BACKUP_INTERVALS, MAX_BACKUP_BYTES, MAX_KEEP_DAYS, MAX_KEEP_LAST } from "./policy";

/** Trim, and reject what is only whitespace. Names arrive from a form. */
const name = z.string().trim().min(1).max(120);

/**
 * A path inside a connection, normalized to one stored form.
 *
 * Leading and trailing slashes are removed and backslashes folded, so the same
 * folder typed three ways is one protected resource rather than three. `..` is
 * refused outright rather than resolved: this is the identity of a thing being
 * backed up, and a selector that can climb out of the connection it names is a
 * selector that can be pointed at somebody else's.
 */
export const subPathSchema = z
    .string()
    .trim()
    .max(1024)
    // Backslashes folded, repeated slashes collapsed, ends trimmed - so the same
    // folder typed five ways is one protected thing rather than five.
    .transform((value) =>
        value
            .replace(/\\/g, "/")
            .replace(/\/{2,}/g, "/")
            .replace(/^\/+|\/+$/g, "")
    )
    .refine((value) => !value.split("/").includes(".."), {
        // i18n-ignore the schema's sentences are said in the reader's words by the actions
        message: "That path cannot contain '..'"
    })
    .refine((value) => !/[\u0000-\u001f\u007f]/.test(value), {
        // i18n-ignore as above
        message: "That path contains control characters"
    });

/**
 * The normalized identity of a protected thing.
 *
 * Uniqueness is enforced on this, so the same database cannot be protected twice
 * under two display names. It is built here rather than at each call site
 * because the parts differ per kind and a selector assembled two ways is a
 * duplicate waiting to happen.
 */
export function buildSelector(kind: ResourceKind, parts: readonly string[] = []): string {
    return [kind, ...parts.filter((part) => part.length > 0)].join(":");
}

/** The kind a selector names, for reading one back: one of Polaris's own, or
 *  one shaped like an app's (whether an app provides it is the registry's to say). */
export function selectorKind(selector: string): ResourceKind | undefined {
    const head = selector.split(":", 1)[0] ?? "";
    return isCoreResourceKind(head) || APP_RESOURCE_KIND.test(head) ? head : undefined;
}

/** A kind an app brings: shaped like one, and not one of Polaris's own. Whether
 *  an installed app provides it is checked where it is used. */
const appKindSchema = z
    .string()
    .max(64)
    .regex(APP_RESOURCE_KIND)
    .refine((kind) => !isCoreResourceKind(kind));

/**
 * What identifies each kind of thing, discriminated so a payload can only carry
 * the fields its own kind needs.
 *
 * The Polaris database has nothing to identify - there is one - which is why it
 * is the only member with no reference at all.
 */
const coreTargetSchema = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("polaris-database") }),
    z.object({ kind: z.literal("managed-database"), databaseId: z.string().uuid() }),
    z.object({ kind: z.literal("external-database"), connectionId: z.string().uuid() }),
    z.object({ kind: z.literal("deploy-volume"), volumeId: z.string().uuid() }),
    z.object({ kind: z.literal("mail-server"), serverId: z.string().uuid() }),
    z.object({
        kind: z.literal("nas-path"),
        connectionId: z.string().uuid(),
        path: subPathSchema
    })
]);

/** Something an installed app keeps for one of its installs - a game world -
 *  identified by the install. */
const appTargetSchema = z.object({ kind: appKindSchema, installedAppId: z.string().uuid() });

export const protectTargetSchema = z.union([coreTargetSchema, appTargetSchema]);

export type ProtectTarget = z.infer<typeof protectTargetSchema>;

/** The selector for a target, built from the one place that knows its shape. */
export function targetSelector(target: ProtectTarget): string {
    if ("installedAppId" in target) return buildSelector(target.kind, [target.installedAppId]);
    switch (target.kind) {
        case "polaris-database":
            return buildSelector("polaris-database");
        case "managed-database":
            return buildSelector("managed-database", [target.databaseId]);
        case "external-database":
            return buildSelector("external-database", [target.connectionId]);
        case "deploy-volume":
            return buildSelector("deploy-volume", [target.volumeId]);
        case "mail-server":
            return buildSelector("mail-server", [target.serverId]);
        case "nas-path":
            return buildSelector("nas-path", [target.connectionId, target.path]);
    }
}

export const protectSchema = z.object({
    target: protectTargetSchema,
    /** Shown in the table. Falls back to the source's own name when absent. */
    name: name.optional(),
    /** Null detaches; absent leaves it as it is. */
    planId: z.string().uuid().nullable().optional()
});

export type ProtectInput = z.infer<typeof protectSchema>;

export const planSchema = z.object({
    name,
    every: z.enum(BACKUP_INTERVALS),
    keepLast: z.number().int().min(0).max(MAX_KEEP_LAST),
    keepDays: z.number().int().min(0).max(MAX_KEEP_DAYS),
    maxBytes: z.number().int().min(0).max(MAX_BACKUP_BYTES),
    notifyOnFailure: z.boolean(),
    /**
     * Where copies go, in the order they are written.
     *
     * At least one, because a plan that writes nowhere is a schedule that
     * silently does nothing - the failure this whole rebuild exists to stop.
     */
    destinationIds: z.array(z.string().uuid()).min(1).max(10)
});

export type PlanInput = z.infer<typeof planSchema>;

export const destinationSchema = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("local"), name, basePath: subPathSchema.default("backups") }),
    z.object({ kind: z.literal("source-local"), name }),
    z.object({
        kind: z.literal("connection"),
        name,
        connectionId: z.string().uuid(),
        basePath: subPathSchema.default("polaris-backups")
    }),
    z.object({
        kind: z.literal("host"),
        name,
        hostId: z.string().uuid(),
        // An absolute path on the machine, which is what somebody means when they
        // say where on a server the copies should go.
        basePath: z
            .string()
            .trim()
            .min(1)
            .max(1024)
            .refine((value) => !value.includes(".."), {
                message: "That path cannot contain '..'" // i18n-ignore said by the actions
            })
    })
]);

export type DestinationInput = z.infer<typeof destinationSchema>;

/** What the console asks for when it lists protected things. */
export const listResourcesSchema = z.object({
    query: z.string().trim().max(200).optional(),
    kind: z.union([z.enum(RESOURCE_KINDS), appKindSchema]).optional(),
    planId: z.string().uuid().optional(),
    status: z.enum(["active", "paused", "missing"]).optional(),
    /** Cursor is the id of the last row of the previous page. */
    cursor: z.string().uuid().optional(),
    limit: z.number().int().min(1).max(100).default(50),
    sort: z.enum(["name", "lastBackupAt", "sizeBytes", "nextDueAt"]).default("lastBackupAt"),
    direction: z.enum(["asc", "desc"]).default("desc")
});

export type ListResourcesInput = z.infer<typeof listResourcesSchema>;

/** The cuts the copies table offers over one resource's history. */
export const POINT_FILTERS = ["all", "restorable", "partial", "failed", "kept"] as const;

/**
 * Where a page of copies ended: the last row's value in the column it is sorted
 * by, and its id. Carried by value so the list goes on when that row is gone.
 */
const pointCursorSchema = z.object({ v: z.string().max(40).nullable(), id: z.string().uuid() });

export function encodePointCursor(value: Date | bigint | null, id: string): string {
    const v = value instanceof Date ? value.toISOString() : (value?.toString() ?? null);
    return JSON.stringify({ v, id });
}

/** Undefined for anything that is not a cursor this module wrote for that column. */
function decodePointCursor(
    raw: string,
    sort: "takenAt" | "sizeBytes" | "expiresAt"
): { value: Date | bigint | null; id: string } | undefined {
    try {
        const { v, id } = pointCursorSchema.parse(JSON.parse(raw));
        if (v === null) return sort === "expiresAt" ? { value: null, id } : undefined;
        if (sort === "sizeBytes") return { value: BigInt(v), id };
        return { value: z.coerce.date().parse(v), id };
    } catch {
        return undefined;
    }
}

/** What the copies table asks for when it lists one resource's copies. */
export const listPointsSchema = z
    .object({
        resourceId: z.string().uuid(),
        query: z.string().trim().max(120).default(""),
        filter: z.enum(POINT_FILTERS).default("all"),
        cursor: z.string().max(200).nullable().default(null),
        limit: z.number().int().min(1).max(200).default(50),
        sort: z.enum(["takenAt", "sizeBytes", "expiresAt"]).default("takenAt"),
        direction: z.enum(["asc", "desc"]).default("desc")
    })
    .transform((input, context) => {
        if (input.cursor === null) return { ...input, cursor: null };
        const cursor = decodePointCursor(input.cursor, input.sort);
        if (cursor) return { ...input, cursor };
        context.addIssue({ code: "custom", path: ["cursor"] });
        return z.NEVER;
    });

export type ListPointsInput = z.infer<typeof listPointsSchema>;

/** More than anybody scrolls to, and still one query's worth of ids. */
const MAX_POINTS_PER_DELETE = 10_000;

/** Deleting copies in bulk. The last restorable copy needs `acknowledgeLast`. */
export const deletePointsSchema = z.object({
    resourceId: z.string().uuid(),
    pointIds: z.array(z.string().uuid()).min(1).max(MAX_POINTS_PER_DELETE),
    acknowledgeLast: z.boolean().default(false)
});

export type DeletePointsInput = z.infer<typeof deletePointsSchema>;

export const restoreSchema = z.object({
    copyId: z.string().uuid(),
    /**
     * Restoring is destructive by definition, so the caller has to say it meant
     * to. A checkbox on a dialog, not a default.
     */
    confirm: z.literal(true)
});

export type RestoreInput = z.infer<typeof restoreSchema>;
