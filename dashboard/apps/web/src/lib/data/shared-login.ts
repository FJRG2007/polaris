/**
 * The login a shared connection signs in with, for a PostgreSQL database
 * Polaris runs.
 *
 * Its own account is the instance's superuser, which is not something to lend:
 * `borrowed.ts` would let whoever borrows it open tables and refuse every query.
 * So the instance is given an account of Polaris's that can read this one
 * database and nothing else, and borrowers go in as that.
 *
 * Nothing about it is stored. The name comes from the connection and the
 * password from the master key, and the account is put right again every few
 * minutes it is used, so a restored backup or a replaced container repairs
 * itself. Where it cannot be made - a cluster, a container that is down - the
 * connection's own login stays, with the limits above.
 */

import { prisma } from "@polaris/db";
import * as core from "@polaris/core";
import { createHmac } from "node:crypto";
import { loadEnv } from "@polaris/config";

export interface SharedLogin {
    readonly username: string;
    readonly password: string;
}

/** How long an account that was just checked is taken as being there. */
const FRESH_MS = 10 * 60_000;
/** How long a failure is remembered, so a stopped container is not asked on every read. */
const FAILED_MS = 60_000;
/** More connections than one process keeps an answer for. */
const KEPT_MAX = 1_000;

interface Kept {
    until: number;
    login: Promise<SharedLogin | null>;
}

const kept = new Map<string, Kept>();

/** The login to open a shared connection with, or null to keep its own. */
export async function sharedLogin(
    ownerId: string,
    connectionId: string
): Promise<SharedLogin | null> {
    const now = Date.now();
    const held = kept.get(connectionId);
    if (held && held.until > now) return held.login;
    const entry: Kept = {
        until: now + FRESH_MS,
        login: prepare(ownerId, connectionId).catch((error: unknown) => {
            entry.until = Date.now() + FAILED_MS;
            console.error("databases: a shared connection's reading account was not made", error);
            return null;
        })
    };
    kept.delete(connectionId);
    kept.set(connectionId, entry);
    if (kept.size > KEPT_MAX) kept.delete(kept.keys().next().value as string);
    return entry.login;
}

async function prepare(ownerId: string, connectionId: string): Promise<SharedLogin | null> {
    const row = await prisma.dataConnection.findFirst({
        where: { id: connectionId, ownerId },
        select: { engine: true, managed: { select: { id: true, parentId: true } } }
    });
    // A database hosted in another's instance already has a plain account.
    if (row?.engine !== "postgres" || !row.managed || row.managed.parentId) return null;
    const { accountScope, runCommands } = await import("@/lib/database-ops/accounts");
    const scope = await accountScope(row.managed.id, ownerId);
    const digest = createHmac("sha256", loadEnv().POLARIS_MASTER_KEY)
        .update(`polaris-shared-login:${connectionId}`)
        .digest();
    const login = {
        username: `polaris_read_${digest.subarray(0, 6).toString("hex")}`,
        password: digest.subarray(6).toString("base64url")
    };
    await runCommands(
        scope,
        [
            core.readerAccountCommand(scope.target, {
                ...login,
                database: scope.context.own.database
            })
        ],
        [login.password]
    );
    return login;
}
