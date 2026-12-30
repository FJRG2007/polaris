/**
 * The one check before something counted by a quota is created or switched on.
 *
 * The count and the write happen in one transaction, behind a lock on the
 * account and the limit, so two requests at once cannot both take the last
 * place. An account with no quota pays nothing: no lock, no count.
 */

import { prisma } from "@polaris/db";
import { quotasFor } from "@polaris/auth";

/** The client, or a transaction on it. */
export type LimitDb = Omit<
    typeof prisma,
    "$connect" | "$disconnect" | "$on" | "$transaction" | "$use" | "$extends"
>;

export class LimitReached extends Error {
    constructor(
        readonly limitId: string,
        readonly max: number
    ) {
        super(`limit reached: ${limitId}`);
        this.name = "LimitReached";
    }
}

export interface LimitCheck {
    readonly limit: string;
    /** How many the account holds now. */
    readonly used: (db: LimitDb) => Promise<number>;
}

/**
 * Run `write` only while the account has room under every check, or throw
 * `LimitReached`.
 */
export async function withRoom<T>(
    userId: string,
    checks: readonly LimitCheck[],
    write: (db: LimitDb) => Promise<T>
): Promise<T> {
    const quotas = await quotasFor(userId);
    const bound = checks.filter((check) => quotas.has(check.limit));
    if (bound.length === 0) return write(prisma as unknown as LimitDb);
    return prisma.$transaction(async (tx) => {
        const db = tx as unknown as LimitDb;
        for (const check of bound) {
            await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`polaris.limit:${userId}:${check.limit}`}))`;
            const max = quotas.get(check.limit)!;
            if ((await check.used(db)) >= max) throw new LimitReached(check.limit, max);
        }
        return write(db);
    });
}
