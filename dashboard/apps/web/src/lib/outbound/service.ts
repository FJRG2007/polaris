/**
 * The names the dashboard connects to, written down, and the ones cut off. The
 * noting and the refusing are `gate.ts`; this is the half with a database.
 */

import { Prisma, prisma } from "@polaris/db";
import { loadEnv } from "@polaris/config";
import { cutOff, outboundName, returnSeen, takeSeen } from "./gate";
import { purposeOf, type OutboundPurpose } from "./known";

/** How long a name not reached any more stays listed. */
export const KEPT_DAYS = 90;
const PAGE = 50;

export interface OutboundHostView {
    readonly host: string;
    readonly purpose: OutboundPurpose | null;
    readonly lastAt: string;
    readonly blocked: boolean;
}

/** Read which names are cut off, so every process here refuses the same ones. */
export async function loadCutOff(): Promise<void> {
    const rows = await prisma.outboundHost.findMany({
        where: { blockedAt: { not: null } },
        select: { host: true }
    });
    cutOff(rows.map((row) => row.host));
}

/** Write down what was reached since the last pass and take the cut off names. */
export async function recordOutbound(): Promise<{ hosts: number }> {
    const seen = takeSeen();
    if (seen.size > 0) {
        const rows = [...seen].map(
            ([host, last]) =>
                Prisma.sql`(${host}, ${new Date(last).toISOString().replace("Z", "")}::text::timestamp)`
        );
        try {
            await prisma.$executeRaw`
                INSERT INTO "OutboundHost" ("host", "firstAt", "lastAt")
                SELECT v.host, v.at, v.at FROM (VALUES ${Prisma.join(rows)}) AS v(host, at)
                ON CONFLICT ("host") DO UPDATE SET
                    "lastAt" = GREATEST("OutboundHost"."lastAt", EXCLUDED."lastAt")
            `;
        } catch (error) {
            returnSeen(seen);
            throw error;
        }
    }
    await loadCutOff();
    await prisma.outboundHost.deleteMany({
        where: { blockedAt: null, lastAt: { lt: new Date(Date.now() - KEPT_DAYS * 86_400_000) } }
    });
    return { hosts: seen.size };
}

/** A page of the names reached, the latest first. */
export async function outboundHosts(input: {
    readonly query: string;
    readonly cursor: string | null;
    readonly blocked: boolean;
}): Promise<{ items: OutboundHostView[]; next: string | null }> {
    // What this process reached a moment ago is part of the answer.
    if (input.cursor === null) await recordOutbound();
    const rows = await prisma.outboundHost.findMany({
        where: {
            ...(input.query ? { host: { contains: input.query } } : {}),
            ...(input.blocked ? { blockedAt: { not: null } } : {})
        },
        orderBy: [{ lastAt: "desc" }, { host: "asc" }],
        take: PAGE + 1,
        ...(input.cursor ? { cursor: { host: input.cursor }, skip: 1 } : {})
    });
    const items = rows.slice(0, PAGE).map((row) => ({
        host: row.host,
        purpose: purposeOf(row.host),
        lastAt: row.lastAt.toISOString(),
        blocked: row.blockedAt !== null
    }));
    return { items, next: rows.length > PAGE ? (items.at(-1)?.host ?? null) : null };
}

/** Where Polaris's own database is. Cutting it off could not be undone from here. */
function databaseHost(): string | null {
    try {
        return outboundName(new URL(loadEnv().POLARIS_DATABASE_URL ?? "").hostname);
    } catch {
        return null;
    }
}

/** Cut a listed name off, or let it be reached again. False when it is not listed,
 *  nothing changed, or it is where Polaris keeps its own data. */
export async function setCutOff(host: string, blocked: boolean): Promise<boolean> {
    if (blocked && host === databaseHost()) return false;
    const { count } = await prisma.outboundHost.updateMany({
        where: { host, blockedAt: blocked ? null : { not: null } },
        data: { blockedAt: blocked ? new Date() : null }
    });
    await loadCutOff();
    return count > 0;
}
