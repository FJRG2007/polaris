/**
 * The passkeys on an account, as every surface that lists one describes them:
 * the security page's table, and the panel for a single device.
 *
 * One reader for both, because the facts a passkey is recognized by are derived
 * rather than stored - a credential registered before Polaris followed the
 * address is bound to the published one, one registered before it recorded the
 * browser belongs to no device, and the browser and system it names are read out
 * of what that browser claimed - and a second copy of those rules would
 * eventually disagree with this one about what the same row is.
 *
 * Never returns the credential itself. A passkey's public key and counter are
 * the authenticator's business; nothing on a screen needs them.
 */

import { prisma } from "@polaris/db";
import { loadEnv } from "@polaris/config";
import { relatedOrigins } from "@/lib/auth";
import { describeClient, passkeyHosts, passkeyNameKey, passkeyRelyingPartyId } from "@polaris/core";
import { like } from "@/lib/db-like";
import { LISTED_SCAN_LIMIT } from "@/lib/list-entry";
import { passkeyKindWhere } from "@/lib/account-lists/passkeys";

export interface PasskeyView {
    id: string;
    name: string;
    /** The relying party it was made under. WebAuthn binds a credential to one. */
    host: string;
    /** The hosts any browser signs in with it on: `host`, and for one made under
     *  the main host, the instance's names under it. */
    hosts: string[];
    /** The other hosts the main host lists for its passkeys, where it signs in
     *  only in a browser with Related Origin Requests. Empty for a passkey made on
     *  any other address. */
    relatedHosts: string[];
    /** The browser that registered it, and the system that browser was on.
     *  "Unknown browser" and "Unknown OS" on a row registered before Polaris
     *  recorded any of it. */
    browser: string;
    os: string;
    /** Where the registration came from. Null on rows that predate the column. */
    ip: string | null;
    /** When the browser, system and address were filled in on a later sign-in
     *  because nothing was recorded when the passkey was added. Null when they
     *  are the registration's own (or still unknown). */
    originSeenAt: string | null;
    /** ISO timestamps; the caller renders them in the reader's locale. */
    addedAt: string;
    /** When it last proved a sign-in, or null if it never has. */
    lastUsedAt: string | null;
    /** When its owner turned it off, or null while it is on. */
    disabledAt: string | null;
    /** A credential bound to a removable key (USB, NFC, Bluetooth) or a passkey
     *  kept by a device or synced across them (`passkeyKind`). */
    kind: PasskeyKind;
}

export type PasskeyKind = "passkey" | "securityKey";

/**
 * Whether a credential is a security key: bound to one authenticator that is
 * reached over USB, NFC or Bluetooth and is not built in. A synced credential,
 * one held by the device itself (`internal`) or one whose transports were never
 * reported is a passkey. `passkeyKindWhere` asks the database the same question.
 */
export function passkeyKind(deviceType: string, transports: string | null): PasskeyKind {
    if (deviceType !== "singleDevice" || !transports) return "passkey";
    const list = transports.split(",").map((entry) => entry.trim());
    if (list.includes("internal")) return "passkey";
    return list.some((entry) => entry === "usb" || entry === "nfc" || entry === "ble")
        ? "securityKey"
        : "passkey";
}

/** What a passkey row is read with: never the credential itself. */
export const PASSKEY_SELECT = {
    id: true,
    name: true,
    rpId: true,
    ip: true,
    userAgent: true,
    userAgentBrands: true,
    userAgentPlatform: true,
    originSeenAt: true,
    createdAt: true,
    lastUsedAt: true,
    disabledAt: true,
    deviceType: true,
    transports: true
} as const;

interface PasskeyRow {
    id: string;
    name: string | null;
    rpId: string | null;
    ip: string | null;
    userAgent: string | null;
    userAgentBrands: string | null;
    userAgentPlatform: string | null;
    originSeenAt: Date | null;
    createdAt: Date;
    lastUsedAt: Date | null;
    disabledAt: Date | null;
    deviceType: string;
    transports: string | null;
}

/** The main host and every host the instance answers on, as `passkeyHosts`
 *  reads them. Read once per list; a failure only costs the related hosts,
 *  never the list itself. */
export interface LiveHosts {
    main: string | null;
    hosts: readonly string[];
}

export async function liveHosts(): Promise<LiveHosts> {
    return Promise.resolve()
        .then(() => relatedOrigins())
        .catch(() => ({ main: null, hosts: [] as string[] }));
}

/** One row as every list describes it. `hostOf` from `passkeyHostReader`,
 *  `live` from `liveHosts`. */
export function passkeyViewOf(
    row: PasskeyRow,
    hostOf: (rpId: string | null) => string,
    live: LiveHosts
): PasskeyView {
    const client = describeClient(row.userAgent, row.userAgentBrands, row.userAgentPlatform);
    const host = hostOf(row.rpId);
    const works = passkeyHosts(host, live.main, live.hosts);
    return {
        id: row.id,
        name: row.name?.trim() || "Unnamed passkey",
        host,
        hosts: works.own,
        relatedHosts: works.related,
        browser: client.browser,
        os: client.os,
        ip: row.ip,
        originSeenAt: row.originSeenAt?.toISOString() ?? null,
        addedAt: row.createdAt.toISOString(),
        lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
        disabledAt: row.disabledAt?.toISOString() ?? null,
        kind: passkeyKind(row.deviceType, row.transports)
    };
}

/**
 * A user's passkeys, oldest first.
 *
 * `userAgent` narrows them to the ones a single browser registered, which is
 * what the device panel needs - matched exactly, because a browser reports
 * itself the same way every time and anything looser would attach one device's
 * credentials to another. Rows from before the browser was recorded carry none
 * and so belong to no device, which is the honest answer rather than a guess.
 */
export async function listUserPasskeys(userId: string, userAgent?: string): Promise<PasskeyView[]> {
    const rows = await prisma.passkey.findMany({
        where: { userId, ...(userAgent ? { userAgent } : {}) },
        orderBy: { createdAt: "asc" },
        select: PASSKEY_SELECT
    });
    const [hostOf, live] = [passkeyHostReader(), await liveHosts()];
    return rows.map((row) => passkeyViewOf(row, hostOf, live));
}

/**
 * The address a passkey row signs in on. Rows from before passkeys followed the
 * address carry none: every one of them was issued under the published app URL.
 * Returned as a reader so a list resolves the published address once.
 */
export function passkeyHostReader(): (rpId: string | null) => string {
    const published = passkeyRelyingPartyId(loadEnv().POLARIS_APP_URL) ?? "";
    return (rpId) => rpId ?? published;
}

/** How many distinct addresses a summary names before it stops naming them. */
export const PASSKEY_SUMMARY_HOSTS_MAX = 50;

/** What a screen needs to know about an account's passkeys without holding
 *  them: how many, how many still sign in, and the addresses they work on. */
export interface PasskeySummary {
    total: number;
    enabled: number;
    /** The addresses the passkeys sign in on in any browser, or null when they
     *  were made on more than `PASSKEY_SUMMARY_HOSTS_MAX` addresses and the
     *  answer would be partial. */
    hosts: string[] | null;
    /** Where they also sign in in a browser with Related Origin Requests. */
    relatedHosts: string[];
    /** Whether one of them is a physical security key. */
    hasSecurityKey?: boolean;
}

/** A user's passkeys counted and their addresses named, never listed. */
export async function passkeySummaryOf(userId: string): Promise<PasskeySummary> {
    const [total, enabled, bound, securityKey] = await Promise.all([
        prisma.passkey.count({ where: { userId } }),
        prisma.passkey.count({ where: { userId, disabledAt: null } }),
        prisma.passkey.findMany({
            where: { userId },
            distinct: ["rpId"],
            select: { rpId: true },
            take: PASSKEY_SUMMARY_HOSTS_MAX + 1
        }),
        prisma.passkey.findFirst({
            where: { userId, ...passkeyKindWhere("securityKey") },
            select: { id: true }
        })
    ]);
    const hasSecurityKey = Boolean(securityKey);
    if (bound.length > PASSKEY_SUMMARY_HOSTS_MAX) {
        return { total, enabled, hosts: null, relatedHosts: [], hasSecurityKey };
    }
    const [hostOf, live] = [passkeyHostReader(), await liveHosts()];
    const works = bound.map((row) => passkeyHosts(hostOf(row.rpId), live.main, live.hosts));
    return {
        total,
        enabled,
        hasSecurityKey,
        hosts: [...new Set(works.flatMap((entry) => entry.own))],
        relatedHosts: [...new Set(works.flatMap((entry) => entry.related))]
    };
}

/**
 * The user's passkey a new name would repeat (`passkeyNameKey`), or null. Asks
 * the database for the names holding the name's longest word, then compares
 * those whole, so the read stays bounded however many passkeys there are.
 */
export async function findPasskeyNamed(
    userId: string,
    name: string
): Promise<{ id: string; name: string } | null> {
    const key = passkeyNameKey(name);
    if (!key) return null;
    const word = key
        .split(" ")
        .reduce((longest, part) => (part.length > longest.length ? part : longest));
    const rows = await prisma.passkey.findMany({
        where: { userId, name: like(word) },
        orderBy: { createdAt: "desc" },
        select: { id: true, name: true },
        take: LISTED_SCAN_LIMIT
    });
    const found = rows.find((row) => row.name && passkeyNameKey(row.name) === key);
    return found?.name ? { id: found.id, name: found.name.trim() } : null;
}
