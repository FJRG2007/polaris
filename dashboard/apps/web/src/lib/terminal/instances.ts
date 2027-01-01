/**
 * The account's Polaris Terminals as the web screen (/terminals) shows
 * them: the ones it signed in, and the ones somebody shared with it. Online is
 * whether a relay socket is open for it right now (`relayNode`), never a poll.
 */

import { z } from "zod";
import { prisma } from "@polaris/db";
import { hasPermission } from "@polaris/core";
import { getUserPermissions, revokeApiKey } from "@polaris/auth";
import { forgetSubject } from "@/lib/access/forget";
import { grantedSubjects } from "@/lib/access/grants";
import { liveNode } from "@/lib/terminal/presence";
import { TERMINAL_CONTROL_SCOPE, TERMINAL_GRANT } from "@/lib/terminal/relay";

/** How many terminals one list returns. A person has a handful; the cap only
 *  keeps a runaway account from returning an unbounded page. */
const LIST_MAX = 200;

export const terminalLabelSchema = z.string().trim().min(1).max(60);

export interface TerminalView {
    readonly id: string;
    readonly name: string | null;
    readonly os: string | null;
    readonly version: string | null;
    readonly online: boolean;
    /** True when it never connected and its version cannot: only installing a
     *  newer Polaris Terminal on that computer fixes it. */
    readonly outdated: boolean;
    /** True when that version cannot update itself either, so only a download
     *  on that computer replaces it. */
    readonly manualUpdate: boolean;
    /** False when its relay socket is refused: the sign-in does not carry
     *  `terminal.control`, or its owner no longer holds that permission. */
    readonly reachable: boolean;
    /** True when the owner does not hold `terminal.control`, so signing in
     *  again cannot help until an administrator grants it. */
    readonly controlWithheld: boolean;
    readonly lastSeenAt: string | null;
    readonly createdAt: string;
    /** `owner` for the account's own; otherwise what a share of it gives. */
    readonly access: "owner" | "view" | "control";
    /** Whose terminal it is, for a shared one. */
    readonly ownerName: string | null;
}

const select = {
    id: true,
    userId: true,
    name: true,
    label: true,
    os: true,
    version: true,
    relayNode: true,
    lastSeenAt: true,
    createdAt: true,
    user: { select: { name: true } },
    apiKey: {
        select: { scopes: true, clientName: true, clientOs: true, clientVersion: true, lastUsedUserAgent: true }
    }
} as const;

type Row = {
    id: string;
    userId: string;
    name: string | null;
    label: string | null;
    os: string | null;
    version: string | null;
    relayNode: string | null;
    lastSeenAt: Date | null;
    createdAt: Date;
    user: { name: string | null };
    apiKey: {
        scopes: string;
        clientName: string | null;
        clientOs: string | null;
        clientVersion: string | null;
        lastUsedUserAgent: string | null;
    };
};

/** Releases older than this panic as they open the relay socket, so they sign in
 *  and never connect. */
const FIRST_CONNECTING_VERSION = "v0.2026.12.23.00.00";

/** Releases older than this cannot install an update: they asked GitHub for a
 *  file that was not there, or could not write a Program Files install. */
const FIRST_SELF_UPDATING_VERSION = "v0.2026.12.03.11.00";

const RELEASE_VERSION = /^v0\.\d{4}\.\d{2}\.\d{2}\.\d{2}\.\d{2}/;

/** What the terminal last said it was (`polaris-terminal/<version> (<os>; <arch>)`).
 *  Newer than what it said at sign-in once it has updated itself. */
function lastAgent(userAgent: string | null): { version: string; os: string } | null {
    const match = /^polaris-terminal\/(\S+) \(([a-z]+);/.exec(userAgent ?? "");
    return match ? { version: match[1]!, os: match[2]! } : null;
}

/** Whether a key's stored scope list holds `terminal.control`. */
function holdsControl(scopes: string): boolean {
    try {
        const list: unknown = JSON.parse(scopes);
        return Array.isArray(list) && list.includes(TERMINAL_CONTROL_SCOPE);
    } catch {
        return false;
    }
}

/**
 * Which of these accounts hold `terminal.control` right now, judged the way
 * `verifyApiKey` narrows a key's scopes before the relay reads them.
 */
async function holdingControl(userIds: readonly string[]): Promise<Set<string>> {
    const ids = [...new Set(userIds)];
    if (ids.length === 0) return new Set();
    const users = await prisma.user.findMany({
        where: { id: { in: ids } },
        select: { id: true, isAdmin: true }
    });
    const held = await Promise.all(
        users.map(async (user) =>
            user.isAdmin || hasPermission(await getUserPermissions(user.id), TERMINAL_CONTROL_SCOPE)
                ? user.id
                : null
        )
    );
    return new Set(held.filter((id): id is string => id !== null));
}

function view(row: Row, access: TerminalView["access"], ownerHoldsControl: boolean): TerminalView {
    const agent = lastAgent(row.apiKey.lastUsedUserAgent);
    const version = row.version ?? agent?.version ?? row.apiKey.clientVersion;
    const outdated =
        !row.lastSeenAt &&
        !row.relayNode &&
        RELEASE_VERSION.test(version ?? "") &&
        version! < FIRST_CONNECTING_VERSION;
    return {
        id: row.id,
        // Until its first hello, what the terminal said when it signed in.
        name: row.label ?? row.name ?? row.apiKey.clientName,
        os: row.os ?? agent?.os ?? row.apiKey.clientOs,
        version,
        online: Boolean(liveNode(row)),
        outdated,
        manualUpdate: outdated && version! < FIRST_SELF_UPDATING_VERSION,
        reachable: ownerHoldsControl && holdsControl(row.apiKey.scopes),
        controlWithheld: !ownerHoldsControl,
        lastSeenAt: row.lastSeenAt?.toISOString() ?? null,
        createdAt: row.createdAt.toISOString(),
        access,
        ownerName: access === "owner" ? null : row.user.name
    };
}

/** A key that still lets its terminal in. */
const liveKey = { revokedAt: null, enabled: true } as const;

/**
 * Give every live terminal sign-in of this account its row. A terminal is the
 * account's from the moment its sign-in is approved; the row used to appear
 * only once its relay socket authenticated, so a terminal whose socket never
 * got through (an older build, an address the socket cannot reach, a key
 * without `terminal.control`) was signed in and nowhere to be seen or signed
 * out. Done on read so sign-ins from before this are picked up too. Bounded by
 * the list cap; `skipDuplicates` makes a race with the relay's upsert harmless.
 */
export async function adoptSignedInTerminals(userId: string, now = new Date()): Promise<void> {
    const keys = await prisma.apiKey.findMany({
        where: {
            userId,
            kind: "terminal",
            ...liveKey,
            terminalInstance: { is: null },
            OR: [{ expiresAt: null }, { expiresAt: { gt: now } }]
        },
        select: { id: true },
        take: LIST_MAX
    });
    if (keys.length === 0) return;
    await prisma.terminalInstance.createMany({
        data: keys.map((key) => ({ userId, apiKeyId: key.id })),
        skipDuplicates: true
    });
}

export async function listTerminals(
    userId: string
): Promise<{ owned: TerminalView[]; shared: TerminalView[] }> {
    await adoptSignedInTerminals(userId);
    const [owned, grants] = await Promise.all([
        prisma.terminalInstance.findMany({
            where: { userId, apiKey: liveKey },
            select,
            orderBy: [{ lastSeenAt: { sort: "desc", nulls: "last" } }, { createdAt: "desc" }],
            take: LIST_MAX
        }),
        grantedSubjects(userId, TERMINAL_GRANT)
    ]);
    const sharedIds = [...grants.keys()].slice(0, LIST_MAX);
    const shared =
        sharedIds.length === 0
            ? []
            : await prisma.terminalInstance.findMany({
                  where: { id: { in: sharedIds }, userId: { not: userId }, apiKey: liveKey },
                  select,
                  orderBy: { createdAt: "desc" }
              });
    const holders = await holdingControl([
        ...(owned.length > 0 ? [userId] : []),
        ...shared.map((row) => row.userId)
    ]);
    return {
        owned: owned.map((row) => view(row, "owner", holders.has(userId))),
        shared: shared.map((row) =>
            view(
                row,
                grants.get(row.id) === "control" ? "control" : "view",
                holders.has(row.userId)
            )
        )
    };
}

/**
 * A terminal a link was handed out for, as somebody with no account sees it,
 * and whose it is (the viewer ticket is written under them), or null once
 * it was signed out.
 */
export async function linkedTerminal(
    id: string
): Promise<{ view: TerminalView; ownerId: string } | null> {
    const row = await prisma.terminalInstance.findFirst({
        where: { id, apiKey: liveKey },
        select
    });
    if (!row) return null;
    const holders = await holdingControl([row.userId]);
    return { view: view(row, "view", holders.has(row.userId)), ownerId: row.userId };
}

/** One terminal the caller may at least watch, or null. */
export async function terminalFor(userId: string, id: string): Promise<TerminalView | null> {
    const { owned, shared } = await listTerminals(userId);
    return owned.find((one) => one.id === id) ?? shared.find((one) => one.id === id) ?? null;
}

export async function renameTerminal(userId: string, id: string, label: string): Promise<boolean> {
    const done = await prisma.terminalInstance.updateMany({
        where: { id, userId },
        data: { label }
    });
    return done.count === 1;
}

/**
 * Sign a terminal out: its key is revoked (kept for the audit trail), its row
 * and every share of it go. The relay closes its socket on the next standing
 * check, within a minute, and it cannot come back without signing in again.
 */
export async function revokeTerminal(userId: string, id: string): Promise<boolean> {
    const row = await prisma.terminalInstance.findFirst({
        where: { id, userId },
        select: { apiKeyId: true }
    });
    if (!row) return false;
    await revokeApiKey(userId, row.apiKeyId);
    await prisma.terminalInstance.deleteMany({ where: { id, userId } });
    await forgetSubject("terminal.instance", id);
    return true;
}
