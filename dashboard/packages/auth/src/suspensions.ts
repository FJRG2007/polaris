/**
 * Accounts suspended from one app, or from a part of it.
 *
 * A suspension is a deny over the permissions it took, written on the row when it
 * was made, so every check that reaches the authorization engine refuses it -
 * pages, actions, API keys and tools - without knowing which apps are installed.
 * The rest of the account keeps working.
 */

import { prisma } from "@polaris/db";
import * as core from "@polaris/core";
import { perRequest } from "./request-cache.js";

export interface ActiveSuspension {
    readonly id: string;
    readonly app: string;
    /** "" for the whole app. */
    readonly scope: string;
    readonly permissions: readonly string[];
    readonly reason: string;
    /** Null until somebody lifts it. */
    readonly until: Date | null;
    readonly createdAt: Date;
}

function stored(raw: string): string[] {
    try {
        const parsed: unknown = JSON.parse(raw);
        return Array.isArray(parsed)
            ? parsed.filter((one): one is string => typeof one === "string")
            : [];
    } catch {
        return [];
    }
}

/** What is in force against an account now. */
export const activeSuspensions = perRequest(async function activeSuspensions(
    userId: string
): Promise<ActiveSuspension[]> {
    const rows = await prisma.appSuspension.findMany({
        where: { userId, liftedAt: null, OR: [{ until: null }, { until: { gt: new Date() } }] },
        orderBy: { createdAt: "desc" },
        select: {
            id: true,
            app: true,
            scope: true,
            permissions: true,
            reason: true,
            until: true,
            createdAt: true
        }
    });
    return rows.map((row) => ({ ...row, permissions: stored(row.permissions) }));
});

/** The suspensions as deny statements for the authorization engine. */
export async function suspensionStatements(userId: string): Promise<core.PolicyStatement[]> {
    return (await activeSuspensions(userId))
        .filter((row) => row.permissions.length > 0)
        .map((row) => ({
            effect: "deny" as const,
            actions: [...row.permissions],
            resources: ["*"]
        }));
}

/** The suspension that takes `permission` from an account, or null. */
export async function suspensionOf(
    userId: string,
    permission: string
): Promise<ActiveSuspension | null> {
    return (
        (await activeSuspensions(userId)).find((row) =>
            row.permissions.some((pattern) => core.matchesGlob(pattern, permission))
        ) ?? null
    );
}
