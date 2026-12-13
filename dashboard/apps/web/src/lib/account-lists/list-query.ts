/**
 * What the account's own lists are narrowed by, read the same way by every one
 * of them: a search, normalized once, and a page asked for by cursor and size.
 *
 * The cuts themselves, and the search's normalizer, are in `filters.ts`, which
 * the screens import too. Every list here belongs to the person reading it, so
 * none of these readers takes anything but the signed-in user's id for whose
 * rows to read - the browser names the search, the cuts and where to continue,
 * never the owner.
 */

import { z } from "zod";
import { like } from "@/lib/db-like";
import { MAX_PAGE, type Page } from "@/lib/pagination/cursor";
import type { UsedWithin } from "./filters";

/** How many rows a page of an account list holds unless it asks for fewer. */
export const ACCOUNT_PAGE = 50;

/** A cursor as it comes back from the browser: opaque, bounded, or none. */
export const cursorSchema = z.string().max(400).nullable();

const limitSchema = z.number().int().min(1).max(MAX_PAGE).optional();

/** The case-insensitive "contains" every list searches with. */
export { like };

/**
 * One page of an account list, or `{ error: "failed" }` - which the table
 * words as its generic failure - when it could not be read. The params,
 * cursor and size are validated here before anything is asked of the
 * database; a failure inside the read is logged, never sent back as its text.
 */
export async function readListPage<T, P>(
    schema: z.ZodType<P, z.ZodTypeDef, unknown>,
    input: { cursor: unknown; params: unknown; limit: unknown },
    read: (params: P, cursor: string | null, limit?: number) => Promise<Page<T>>
): Promise<Page<T> | { error: string }> {
    const params = schema.safeParse(input.params);
    const cursor = cursorSchema.safeParse(input.cursor);
    const limit = limitSchema.safeParse(input.limit);
    if (!params.success || !cursor.success || !limit.success)
        return { error: "failed" };
    try {
        return await read(params.data, cursor.data, limit.data);
    } catch (error) {
        console.error("[account-lists] page read failed", error);
        return { error: "failed" };
    }
}

const DAY_MS = 24 * 60 * 60 * 1000;
const WITHIN_DAYS = { week: 7, month: 30, quarter: 90 } as const;

/** Past this, a thing nobody has used is worth a look ("stale"). */
export const STALE_DAYS = 90;

/**
 * The condition for a "last used" cut on a nullable timestamp column. "never"
 * is the rows it is null on; "stale" is never used or not for `STALE_DAYS`.
 */
export function usedWithinWhere(
    field: string,
    used: UsedWithin,
    now = Date.now()
): Record<string, unknown> | null {
    if (used === "any") return null;
    if (used === "never") return { [field]: null };
    if (used === "stale")
        return {
            OR: [{ [field]: null }, { [field]: { lt: new Date(now - STALE_DAYS * DAY_MS) } }]
        };
    return { [field]: { gte: new Date(now - WITHIN_DAYS[used] * DAY_MS) } };
}
