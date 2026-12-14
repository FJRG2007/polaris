/**
 * The browser extension's connection to an account, from asking to being cut off.
 *
 * **Why the extension asks for this before anything else.** It used to start at
 * the vault: the first thing it did was ask to be let into one, and everything it
 * held was a vault credential. That made "connected to Polaris" mean "signed in
 * to a vault", so an account with no vault had nothing to connect, and ending the
 * extension's access meant hunting through a vault's client list. The extension
 * is the product's window in the toolbar rather than one feature of it, so what
 * it asks for first is a connection to the ACCOUNT, and a vault is something that
 * connection may then be used for.
 *
 * **The shape is the device-authorization one**, the same as the vault's own
 * sign-in: the extension opens a request, shows a short code, and Polaris - in a
 * browser that is already signed in - approves it. Nothing the extension holds is
 * worth anything until then, and what it is handed afterwards is one bearer token
 * this table stores only the hash of.
 *
 * **Cutting it off is one row.** Every request the extension makes presents that
 * token and is checked here, so ending a connection from the Sessions screen
 * stops the next one, wherever that browser is. It also revokes the vault tokens
 * of any client that connection let in, because a connection that is cut off must
 * not leave a vault open behind it.
 *
 * **It answers to the same controls a browser session does.** It can be tied to
 * the address it was last seen at, by its own row or by the account's rule for
 * computers, and a connection that turns up from somewhere else is ended the way
 * a session is. Signing the account out everywhere, closing it or having an
 * administrator end its sessions ends these too - a connection that outlived
 * all of those would be the one way into the account nothing on screen reached.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { recordAudit } from "@/lib/audit-service";
import { extensionClient } from "@/lib/extension/declared-client";
import { generateToken, hashToken } from "@polaris/core/tokens";
import { notifySessionsClosed } from "@/lib/notifications/session-events";
import { addressPinned, describeClient, isHandheld, type AddressPinScope } from "@polaris/core";
import { AUTHORIZATION_POLL_MS, AUTHORIZATION_TTL_MS, newUserCode } from "@/lib/device-code";
import { readerWords } from "@/lib/i18n/reader-words";
import { isDeviceBlocked } from "@/lib/device-sessions/device-key";

/** How long a connection of the same browser on the same system has to have
 *  gone unused before a new one retires it as a reinstall's leftover. */
const LEFTOVER_IDLE_MS = 30 * 24 * 60 * 60 * 1000;

/** What the extension is handed when it asks. */
export interface OpenedConnection {
    readonly userCode: string;
    /** The extension's own secret, sent back on every poll. Never stored as-is. */
    readonly deviceCode: string;
    readonly expiresAt: Date;
    readonly pollMs: number;
}

/** What an extension says about itself when it asks, and what the request looked
 *  like. The second half is read off the request, never out of its body. */
export interface ConnectionRequest {
    /** The extension's own id for this install. Its claim, never verified. */
    readonly deviceId: string;
    readonly deviceName: string;
    readonly requestIp: string | null;
    readonly requestUserAgent: string | null;
    readonly requestHost: string | null;
}

/** A waiting request, as the person deciding on it is shown it. */
export interface PendingConnection {
    readonly userCode: string;
    /** What the extension called itself. A label, never a decision. */
    readonly device: string;
    /** What the request itself said, which is what the decision rests on. */
    readonly browser: string;
    readonly os: string;
    readonly requestIp: string | null;
    readonly host: string | null;
    readonly requestedAt: string;
    readonly expiresAt: string;
}

/** A connection, as its owner sees it on the Sessions screen. */
export interface ExtensionSessionView {
    readonly id: string;
    readonly name: string;
    readonly browser: string;
    readonly os: string;
    readonly ip: string | null;
    readonly host: string | null;
    readonly createdAt: string;
    readonly lastSeenAt: string;
    /** How many vault clients this connection let in, so ending it says what
     *  else it takes with it. */
    readonly vaultClients: number;
    /** This connection's own answer to the address lock, or null to follow the
     *  account's rule. */
    readonly pinToAddress: boolean | null;
    /** What the account's rule says for it, which is what null means. */
    readonly pinnedByRule: boolean;
    /** The browser session that approved it - a tab the extension opened in
     *  its own browser - so the sessions screen can place it beside that
     *  browser (`groupByDevice`). Null when nobody recorded one. */
    readonly approvedBySessionId: string | null;
    /** The device key Polaris Desktop on the same computer proved it shares
     *  (`lib/device-sessions/device-pairing`), or null when nothing did. */
    readonly deviceKey: string | null;
}

/** The connection behind a token on a request. */
export interface ExtensionPrincipal {
    readonly id: string;
    readonly userId: string;
    readonly deviceId: string;
    readonly name: string;
}

/** The bearer token on a request from the extension, or null. */
export function bearerToken(request: Request): string | null {
    const header = request.headers.get("authorization");
    if (!header) return null;
    const [scheme, value] = header.split(" ");
    if (!scheme || scheme.toLowerCase() !== "bearer" || !value) return null;
    return value.trim() || null;
}

/** Whether a thrown Prisma error is a unique-constraint violation (P2002) - here,
 *  a short code another opener wrote first. */
function isUniqueViolation(caught: unknown): boolean {
    return (
        typeof caught === "object" &&
        caught !== null &&
        (caught as { code?: string }).code === "P2002"
    );
}

/**
 * Open a request.
 *
 * Unauthenticated by nature - nobody has said who they are yet - so the caller
 * rate-limits it, and what comes back is useless until somebody signed in to
 * Polaris approves it. Null when every code it drew was taken, which is a
 * refusal the caller passes on rather than an exception the extension cannot act
 * on.
 */
export async function openExtensionConnection(
    input: ConnectionRequest,
    random: (size: number) => Uint8Array,
    now = new Date()
): Promise<OpenedConnection | null> {
    // Requests nobody came back for are dead weight the moment they expire, and
    // these are opened far more often than they are answered.
    await prisma.extensionAuthorization.deleteMany({ where: { expiresAt: { lt: now } } });

    const expiresAt = new Date(now.getTime() + AUTHORIZATION_TTL_MS);
    const deviceCode = `${generateToken()}${generateToken()}`;

    for (let attempt = 0; attempt < 5; attempt += 1) {
        const userCode = newUserCode(random);
        try {
            await prisma.extensionAuthorization.create({
                data: {
                    codeHash: hashToken(deviceCode),
                    userCode,
                    status: "pending",
                    deviceId: input.deviceId,
                    deviceName: input.deviceName,
                    requestIp: input.requestIp,
                    requestUserAgent: input.requestUserAgent,
                    requestHost: input.requestHost,
                    expiresAt
                }
            });
            return { userCode, deviceCode, expiresAt, pollMs: AUTHORIZATION_POLL_MS };
        } catch (caught) {
            // A taken code is a row somebody else is waiting on: draw another
            // rather than hand back a code that is not this request's.
            if (!isUniqueViolation(caught)) throw caught;
        }
    }
    return null;
}

/** The request behind a code, or null for anything that cannot be answered -
 *  unknown, expired and already answered are one answer, because the code is
 *  short enough to guess at. */
export async function describeExtensionConnection(
    userCode: string,
    now = new Date()
): Promise<PendingConnection | null> {
    const row = await prisma.extensionAuthorization.findUnique({ where: { userCode } });
    if (!row || row.status !== "pending" || row.expiresAt <= now) return null;
    const client = extensionClient(row.deviceName, describeClient(row.requestUserAgent));
    return {
        userCode: row.userCode,
        device: row.deviceName,
        browser: client.browser,
        os: client.os,
        requestIp: row.requestIp,
        host: row.requestHost,
        requestedAt: row.createdAt.toISOString(),
        expiresAt: row.expiresAt.toISOString()
    };
}

/** Let it in, or turn it away. The row is answered in place; the connection
 *  itself is made when the extension collects it, which is the only moment the
 *  token can be handed over without being stored. */
export async function answerExtensionConnection(input: {
    readonly userId: string;
    readonly userCode: string;
    readonly approve: boolean;
    readonly sessionId: string | null;
}): Promise<{ error?: string }> {
    const answered = await prisma.extensionAuthorization.updateMany({
        where: { userCode: input.userCode, status: "pending", expiresAt: { gt: new Date() } },
        data: {
            status: input.approve ? "approved" : "denied",
            userId: input.userId,
            approvedBySessionId: input.approve ? input.sessionId : null
        }
    });
    if (answered.count === 0) {
        return { error: (await readerWords("account"))("extension.errors.nothingWaiting") };
    }
    return {};
}

/** Where a request stands, and the connection when it has been approved. */
export type ClaimedConnection =
    | { readonly status: "pending" | "denied" | "expired" }
    | {
          readonly status: "approved";
          /** Handed over exactly once: the row is spent by the time this returns. */
          readonly token: string;
          readonly account: { readonly id: string; readonly name: string; readonly email: string };
      };

/**
 * Collect an approval and become a connection.
 *
 * The token is minted here rather than at approval, so nothing anywhere holds a
 * usable credential for a request that was never collected. One connection per
 * (account, install): connecting the same browser twice replaces what it held
 * instead of filling the list with rows for one extension.
 */
export async function claimExtensionConnection(
    deviceCode: string,
    seen: {
        readonly ip: string | null;
        readonly userAgent: string | null;
        readonly host: string | null;
    },
    now = new Date()
): Promise<ClaimedConnection> {
    const row = await prisma.extensionAuthorization.findUnique({
        where: { codeHash: hashToken(deviceCode) }
    });
    if (!row) return { status: "expired" };
    if (row.expiresAt <= now) {
        await prisma.extensionAuthorization.deleteMany({ where: { id: row.id } });
        return { status: "expired" };
    }
    if (row.status === "denied") {
        await prisma.extensionAuthorization.deleteMany({ where: { id: row.id } });
        return { status: "denied" };
    }
    if (row.status !== "approved" || !row.userId) return { status: "pending" };

    const account = await prisma.user.findUnique({
        where: { id: row.userId },
        select: { id: true, name: true, email: true, bannedAt: true }
    });
    // Approved by an account that has since been shut: the request dies with it
    // rather than becoming a connection nothing would let through anyway.
    if (!account || account.bannedAt) {
        await prisma.extensionAuthorization.deleteMany({ where: { id: row.id } });
        return { status: "denied" };
    }

    const token = generateToken();
    const client = extensionClient(
        row.deviceName,
        describeClient(seen.userAgent ?? row.requestUserAgent)
    );
    const session = await prisma.extensionSession.upsert({
        where: { userId_deviceId: { userId: account.id, deviceId: row.deviceId } },
        create: {
            userId: account.id,
            deviceId: row.deviceId,
            name: row.deviceName,
            browser: client.browser,
            os: client.os,
            ip: seen.ip ?? row.requestIp,
            userAgent: seen.userAgent ?? row.requestUserAgent,
            host: seen.host ?? row.requestHost,
            tokenHash: hashToken(token),
            approvedBySessionId: row.approvedBySessionId
        },
        update: {
            name: row.deviceName,
            browser: client.browser,
            os: client.os,
            ip: seen.ip ?? row.requestIp,
            userAgent: seen.userAgent ?? row.requestUserAgent,
            host: seen.host ?? row.requestHost,
            tokenHash: hashToken(token),
            approvedBySessionId: row.approvedBySessionId,
            lastSeenAt: now,
            // A reconnection is this install becoming live again, whatever ended
            // the last one.
            revokedAt: null
        },
        select: { id: true }
    });

    // Anything this install already had a vault open under is adopted by the new
    // connection, which is what makes an extension that was signed in to a vault
    // before connections existed end up managed like every other one.
    await prisma.vaultDevice.updateMany({
        where: { userId: account.id, identifier: row.deviceId },
        data: { extensionSessionId: session.id }
    });

    // What a reinstall left behind: earlier connections of this browser on this
    // system that nothing has used for a month (see `withoutReinstalls`). Their
    // install is gone with the token it held, so ending them takes nothing that
    // works; a recent one is only folded out of the list, never ended, because a
    // second profile of the same browser looks exactly like it.
    const leftovers = await prisma.extensionSession.findMany({
        where: {
            userId: account.id,
            id: { not: session.id },
            revokedAt: null,
            browser: client.browser,
            os: client.os,
            lastSeenAt: { lt: new Date(now.getTime() - LEFTOVER_IDLE_MS) }
        },
        select: { id: true }
    });
    if (leftovers.length > 0) {
        await endConnections(
            account.id,
            leftovers.map((leftover) => leftover.id),
            now
        );
    }

    // Spent: an approval is good for exactly one collection.
    await prisma.extensionAuthorization.deleteMany({ where: { id: row.id } });

    return {
        status: "approved",
        token,
        account: { id: account.id, name: account.name ?? "", email: account.email }
    };
}

/**
 * The connection behind a token, or null when there is none to act for.
 *
 * Revoked, unknown and belonging to a shut account are one answer for the same
 * reason a sign-in refusal is: which of them it was is not the caller's to know.
 * `touch` records that the extension is alive, which is what the Sessions screen
 * reads as "last active".
 */
export async function readExtensionToken(
    token: string | null,
    seen?: {
        readonly ip: string | null;
        readonly userAgent: string | null;
        readonly host: string | null;
    }
): Promise<ExtensionPrincipal | null> {
    if (!token) return null;
    const row = await prisma.extensionSession.findUnique({
        where: { tokenHash: hashToken(token) },
        select: {
            id: true,
            userId: true,
            deviceId: true,
            name: true,
            browser: true,
            os: true,
            ip: true,
            revokedAt: true,
            pinToAddress: true,
            deviceKey: true,
            user: {
                select: {
                    bannedAt: true,
                    disabledAt: true,
                    security: { select: { pinSessionsToAddress: true } }
                }
            }
        }
    });
    if (!row || row.revokedAt || row.user.bannedAt || row.user.disabledAt) return null;
    // A connection proven to run on a computer the account blocked is refused
    // with it - the block names the machine, and this is on that machine.
    if (await isDeviceBlocked(row.userId, row.deviceKey)) return null;

    // The address lock, judged the way a session's is: against where it was last
    // seen, and only where both ends name an address. A request with nothing to
    // compare is not a move.
    const moved = Boolean(seen?.ip && row.ip && seen.ip !== row.ip);
    // Rows written before the declaration was read hold the user agent's guess,
    // so the name is read again here rather than trusted as stored.
    const client = extensionClient(row.name, {
        browser: row.browser ?? "browser",
        os: row.os ?? "Unknown OS"
    });
    if (
        moved &&
        isPinned(
            { os: client.os, pinToAddress: row.pinToAddress },
            row.user.security?.pinSessionsToAddress
        )
    ) {
        await endConnections(row.userId, [row.id]);
        await recordAudit({
            actorId: row.userId,
            action: "account.extension.compromised",
            targetType: "extension",
            targetId: row.id,
            metadata: { from: row.ip, to: seen?.ip ?? null }
        });
        await notifySessionsClosed({
            userId: row.userId,
            count: 1,
            reason: `The ${client.browser} extension was used from a different network address than the one it is locked to, so it was disconnected.`
        });
        return null;
    }

    await prisma.extensionSession
        .update({
            where: { id: row.id },
            data: {
                lastSeenAt: new Date(),
                ...(seen?.ip ? { ip: seen.ip } : {}),
                ...(seen?.host ? { host: seen.host } : {})
            }
        })
        .catch(() => undefined);
    return { id: row.id, userId: row.userId, deviceId: row.deviceId, name: row.name };
}

/** Every live connection this account has, most recently active first. */
export async function listExtensionSessions(
    userId: string,
    only?: { ids: readonly string[]; deviceKeys: readonly string[] }
): Promise<ExtensionSessionView[]> {
    const security = await prisma.userSecurity.findUnique({
        where: { userId },
        select: { pinSessionsToAddress: true }
    });
    const rows = await prisma.extensionSession.findMany({
        where: {
            userId,
            revokedAt: null,
            ...(only
                ? {
                      OR: [
                          { id: { in: [...only.ids] } },
                          { deviceKey: { in: [...only.deviceKeys] } }
                      ]
                  }
                : {})
        },
        orderBy: { lastSeenAt: "desc" },
        select: {
            id: true,
            name: true,
            browser: true,
            os: true,
            ip: true,
            host: true,
            userAgent: true,
            createdAt: true,
            lastSeenAt: true,
            pinToAddress: true,
            approvedBySessionId: true,
            deviceKey: true,
            _count: { select: { vaultDevices: true } }
        }
    });
    const views = rows.map((row) => {
        // Read again from the name rather than taken as stored, so a row written
        // with the user agent's guess (Brave reads as Chrome) shows what the
        // extension said.
        const agent = describeClient(row.userAgent);
        const client = extensionClient(row.name, {
            browser: row.browser ?? agent.browser,
            os: row.os ?? agent.os
        });
        return {
            id: row.id,
            name: row.name,
            browser: client.browser,
            os: client.os,
            ip: row.ip,
            host: row.host,
            createdAt: row.createdAt.toISOString(),
            lastSeenAt: row.lastSeenAt.toISOString(),
            vaultClients: row._count.vaultDevices,
            pinToAddress: row.pinToAddress ?? null,
            approvedBySessionId: row.approvedBySessionId,
            deviceKey: row.deviceKey,
            pinnedByRule: isPinned(
                { os: client.os, pinToAddress: null },
                security?.pinSessionsToAddress
            )
        };
    });
    return withoutReinstalls(views);
}

/**
 * The connections left once an install's earlier lives are folded into its
 * latest one.
 *
 * Why one browser showed as several rows: a connection is keyed by the id the
 * extension keeps in its own storage, and that storage goes with the extension -
 * removing and adding it again, loading a fresh build or clearing the browser's
 * data mints a new id, so the next connection is a new row while the last one
 * stays live with a token nobody holds any more. An earlier connection of the
 * same browser on the same system that has not been heard from since a newer one
 * was made is that leftover, and is not listed. One still in use - a second
 * profile, say - is heard from again and comes back on its own, so nothing that
 * works is hidden for long, and nothing is revoked here.
 */
export function withoutReinstalls<
    T extends {
        readonly browser: string;
        readonly os: string;
        readonly createdAt: string;
        readonly lastSeenAt: string;
    }
>(rows: readonly T[]): T[] {
    const newest = new Map<string, number>();
    const twin = (row: T) => JSON.stringify([row.browser, row.os]);
    for (const row of rows) {
        const made = Date.parse(row.createdAt);
        newest.set(twin(row), Math.max(newest.get(twin(row)) ?? 0, made));
    }
    return rows.filter((row) => (newest.get(twin(row)) ?? 0) <= Date.parse(row.lastSeenAt));
}

/**
 * Whether a connection is tied to its address: its own answer where it gave one,
 * the account's rule for sessions where it did not. The rule's own function, so
 * "computers only" means the same thing for an extension as for the browser it
 * runs in.
 */
function isPinned(
    row: { readonly os: string | null; readonly pinToAddress: boolean | null },
    scope: string | null | undefined
): boolean {
    const os = row.os ?? "Unknown OS";
    return addressPinned(
        {
            bindClient: false,
            pinScope: (scope ?? "off") as AddressPinScope,
            pinThisSession: row.pinToAddress ?? null
        },
        { os, browser: "", ip: null, handheld: isHandheld(os) }
    );
}

/**
 * Tie one connection to its address, untie it, or hand it back to the account's
 * rule. Scoped to the owner, so an id from another account changes nothing.
 */
export async function pinExtensionSession(
    userId: string,
    id: string,
    pinned: boolean | null
): Promise<boolean> {
    const written = await prisma.extensionSession.updateMany({
        where: { id, userId, revokedAt: null },
        data: { pinToAddress: pinned }
    });
    return written.count > 0;
}

/**
 * End one connection.
 *
 * The vault clients it let in go with it: their refresh tokens are revoked, so
 * the next sync fails and the extension drops what it was holding. The device
 * rows stay - they are the vault's own record of what has been signed in - but
 * they are no longer anybody's live client.
 */
export async function revokeExtensionSession(
    userId: string,
    id: string,
    now = new Date()
): Promise<{ revoked: boolean; name: string | null }> {
    const row = await prisma.extensionSession.findFirst({
        where: { id, userId, revokedAt: null },
        select: { id: true, name: true }
    });
    if (!row) return { revoked: false, name: null };
    await endConnections(userId, [row.id], now);
    return { revoked: true, name: row.name };
}

/**
 * End every connection an account has. Returns how many were live.
 *
 * What signing out everywhere, closing the account and an administrator ending
 * its sessions call alongside ending the sessions themselves.
 */
export async function revokeExtensionSessions(userId: string, now = new Date()): Promise<number> {
    const rows = await prisma.extensionSession.findMany({
        where: { userId, revokedAt: null },
        select: { id: true }
    });
    await endConnections(
        userId,
        rows.map((row) => row.id),
        now
    );
    return rows.length;
}

/** End these connections and the vault clients they let in. */
async function endConnections(
    userId: string,
    ids: readonly string[],
    now = new Date()
): Promise<void> {
    if (ids.length === 0) return;
    // One write per row: the token goes with it, and a hash nothing can present
    // again is one less way for a revoked connection to come back.
    for (const id of ids) {
        await prisma.extensionSession.updateMany({
            where: { id, userId, revokedAt: null },
            data: { revokedAt: now, tokenHash: `revoked:${id}` }
        });
    }
    const devices = await prisma.vaultDevice.findMany({
        where: { extensionSessionId: { in: [...ids] } },
        select: { id: true, identifier: true }
    });
    if (devices.length > 0) {
        await prisma.vaultRefreshToken.updateMany({
            where: { deviceId: { in: devices.map((device) => device.id) }, revokedAt: null },
            data: { revokedAt: now }
        });
        // The account credential each of those clients was handed with its
        // approval is an API key of its own, which no token sweep reaches
        // (VULN-0041).
        const { revokeClientKeys } = await import("@/lib/vault/client-key");
        await revokeClientKeys(
            userId,
            devices.map((device) => device.identifier)
        );
    }
}

/** End the connection presenting this token - the extension disconnecting
 *  itself, which needs no session and proves itself with what it holds. */
export async function revokeExtensionToken(token: string): Promise<boolean> {
    const principal = await readExtensionToken(token);
    if (!principal) return false;
    const ended = await revokeExtensionSession(principal.userId, principal.id);
    return ended.revoked;
}
