/**
 * The values an environment's apps keep by name.
 *
 * Each operation is one statement, so two apps writing the same key never leave a
 * mix, and a counter never loses a step. An expired value is gone the moment it
 * expires: every statement looks at the time itself, and the clean-up that frees
 * the room comes later.
 */

import { Prisma, prisma } from "@polaris/db";
import { StoreRefusal } from "./refusal";
import { VALUE_MOST_BYTES, type OperationResult, type StoreOperation } from "./schema";

/** Stored times are UTC without a zone, whatever zone the database is in. */
const NOW = Prisma.sql`(now() AT TIME ZONE 'UTC')`;
const LIVE = Prisma.sql`("expiresAt" IS NULL OR "expiresAt" > ${NOW})`;
const until = (seconds: number | null | undefined) =>
    seconds ? Prisma.sql`${NOW} + make_interval(secs => ${seconds}::int)` : Prisma.sql`NULL::timestamp`;
/** The last code point there is: every name with a prefix sorts before it. */
const LAST = "\u{10ffff}";

interface Row {
    key: string;
    value: string;
    size: number;
    expiresAt: Date | null;
}

const iso = (at: Date | null) => at?.toISOString() ?? null;

export async function runOperation(environmentId: string, ask: StoreOperation): Promise<OperationResult> {
    const here = Prisma.sql`"environmentId" = ${environmentId}::uuid`;
    switch (ask.op) {
        case "get": {
            const [row] = await prisma.$queryRaw<Row[]>`
                SELECT "value", "expiresAt" FROM "AppStoreEntry"
                WHERE ${here} AND "key" = ${ask.key} AND ${LIVE}`;
            return row
                ? { found: true, value: JSON.parse(row.value) as unknown, expiresAt: iso(row.expiresAt) }
                : { found: false, value: null, expiresAt: null };
        }
        case "set": {
            const value = JSON.stringify(ask.value ?? null);
            const size = Buffer.byteLength(value);
            if (size > VALUE_MOST_BYTES)
                throw new StoreRefusal(413, `${ask.key}: a value can be 1 MB at most. Keep it as a file instead.`);
            const expires = until(ask.ttlSeconds);
            if (ask.onlyIf === "present") {
                const changed = await prisma.$executeRaw`
                    UPDATE "AppStoreEntry"
                    SET "value" = ${value}, "size" = ${size}, "expiresAt" = ${expires}, "updatedAt" = ${NOW}
                    WHERE ${here} AND "key" = ${ask.key} AND ${LIVE}`;
                return { stored: changed > 0 };
            }
            const changed = await prisma.$executeRaw`
                INSERT INTO "AppStoreEntry" AS e ("environmentId", "key", "value", "size", "expiresAt", "updatedAt")
                VALUES (${environmentId}::uuid, ${ask.key}, ${value}, ${size}, ${expires}, ${NOW})
                ON CONFLICT ("environmentId", "key") DO UPDATE
                SET "value" = EXCLUDED."value", "size" = EXCLUDED."size",
                    "expiresAt" = EXCLUDED."expiresAt", "updatedAt" = EXCLUDED."updatedAt"
                ${ask.onlyIf === "absent" ? Prisma.sql`WHERE e."expiresAt" <= ${NOW}` : Prisma.empty}`;
            return { stored: changed > 0 };
        }
        case "delete": {
            const gone = await prisma.$queryRaw<{ live: boolean }[]>`
                DELETE FROM "AppStoreEntry" WHERE ${here} AND "key" = ANY(${ask.keys}::text[])
                RETURNING ${LIVE} AS "live"`;
            return { deleted: gone.filter((row) => row.live).length };
        }
        case "increment": {
            const first = String(ask.by);
            const [row] = await prisma.$queryRaw<{ value: string }[]>`
                INSERT INTO "AppStoreEntry" AS e ("environmentId", "key", "value", "size", "expiresAt", "updatedAt")
                VALUES (${environmentId}::uuid, ${ask.key}, ${first}, ${first.length}, ${until(ask.ttlSeconds)}, ${NOW})
                ON CONFLICT ("environmentId", "key") DO UPDATE SET
                    "value" = CASE WHEN e."expiresAt" <= ${NOW} THEN EXCLUDED."value"
                        ELSE (e."value"::bigint + ${ask.by}::bigint)::text END,
                    "size" = 20,
                    "expiresAt" = CASE WHEN e."expiresAt" <= ${NOW} THEN EXCLUDED."expiresAt" ELSE e."expiresAt" END,
                    "updatedAt" = EXCLUDED."updatedAt"
                WHERE e."expiresAt" <= ${NOW} OR e."value" ~ '^-?[0-9]{1,15}$'
                RETURNING "value"`;
            if (!row) throw new StoreRefusal(409, `${ask.key} does not hold a whole number that can be added to.`);
            return { value: Number(row.value) };
        }
        case "expire": {
            const changed = await prisma.$executeRaw`
                UPDATE "AppStoreEntry" SET "expiresAt" = ${until(ask.ttlSeconds)}
                WHERE ${here} AND "key" = ${ask.key} AND ${LIVE}`;
            return { found: changed > 0 };
        }
        case "list": {
            const rows = await prisma.$queryRaw<Row[]>`
                SELECT "key", "size", "expiresAt" FROM "AppStoreEntry"
                WHERE ${here} AND "key" >= ${ask.prefix} AND "key" <= ${ask.prefix + LAST}
                    AND "key" > ${ask.after ?? ""} AND starts_with("key", ${ask.prefix}) AND ${LIVE}
                ORDER BY "key" LIMIT ${ask.limit + 1}`;
            const shown = rows.slice(0, ask.limit);
            return {
                keys: shown.map((row) => ({ key: row.key, size: row.size, expiresAt: iso(row.expiresAt) })),
                next: rows.length > ask.limit ? shown.at(-1)!.key : null
            };
        }
    }
}

/** Free the room of what expired, a piece at a time so no writer waits long. */
export async function sweepExpired(): Promise<number> {
    let total = 0;
    for (;;) {
        const gone = await prisma.$executeRaw`
            DELETE FROM "AppStoreEntry" WHERE ("environmentId", "key") IN (
                SELECT "environmentId", "key" FROM "AppStoreEntry"
                WHERE "expiresAt" <= ${NOW} ORDER BY "expiresAt" LIMIT 5000 FOR UPDATE SKIP LOCKED
            )`;
        total += gone;
        if (gone < 5000 || total >= 500_000) return total;
    }
}
