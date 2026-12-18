/**
 * Public links to one Wi-Fi network: what a friend opens to read the name and
 * password, or to scan the QR.
 *
 * Each link is one `Setting` row under `router.wifi.link.<sha256 of the token>`.
 * The token itself is never stored, so a read of the table cannot reopen a link,
 * and the lookup is a keyed equality on a hash of a 256-bit secret (nothing to
 * time). The row names the network, never the password: the page reads the
 * password when it is opened, so a changed password reaches existing links and a
 * removed network turns them into "expired".
 *
 * A one-time link is spent by an explicit open (`openLink`), not by being fetched,
 * because chat apps and mail scanners fetch every link they are sent. The spend is
 * a compare-and-swap, so two people opening it at once cannot both get the password.
 *
 * Server-only. Nothing here changes a network or its Wi-Fi.
 */

import { prisma } from "@polaris/db";
import { createHash, randomBytes } from "node:crypto";
import { WIFI_LINK_TTLS, type WifiLinkTtl } from "@/lib/router/wifi-share-options";
import { wifiCredentials } from "@/lib/router/equipment/network-service";
import { forgetSettingReads, getSetting, setSetting } from "@/lib/setting-store";

const PREFIX = "router.wifi.link.";
/** Live links one network may hold at once. */
export const MOST_LINKS_PER_NETWORK = 20;

export interface WifiLink {
    readonly routerId: string;
    readonly networkId: string;
    readonly createdBy: string;
    readonly createdAt: number;
    readonly expiresAt: number;
    readonly oneTime: boolean;
    /** When a one-time link was spent; null while it is still good. */
    readonly openedAt: number | null;
}

export interface WifiLinkSummary {
    /** What the dialog names a link by: the start of its hash, never the token. */
    readonly id: string;
    readonly createdAt: number;
    readonly expiresAt: number;
    readonly oneTime: boolean;
}

export interface WifiShareCredentials {
    readonly ssid: string;
    readonly password: string;
    readonly hidden: boolean;
}

export const hashToken = (token: string): string =>
    createHash("sha256").update(token).digest("hex");

const keyOf = (token: string): string => PREFIX + hashToken(token);
const idOf = (key: string): string => key.slice(PREFIX.length, PREFIX.length + 16);

/** Whether a link can still be opened at `now`. */
export function linkLive(link: WifiLink, now: number): boolean {
    return now < link.expiresAt && !(link.oneTime && link.openedAt !== null);
}

function parse(raw: string | null): WifiLink | null {
    if (!raw) return null;
    try {
        const value = JSON.parse(raw) as Partial<WifiLink>;
        if (
            typeof value.routerId !== "string" ||
            typeof value.networkId !== "string" ||
            typeof value.createdBy !== "string" ||
            typeof value.createdAt !== "number" ||
            typeof value.expiresAt !== "number" ||
            typeof value.oneTime !== "boolean"
        )
            return null;
        return { ...(value as WifiLink), openedAt: value.openedAt ?? null };
    } catch {
        return null;
    }
}

/** The live links of one network, newest first. Dead ones are removed as they are met. */
export async function listLinks(
    routerId: string,
    networkId: string,
    now: number = Date.now()
): Promise<WifiLinkSummary[]> {
    const rows = await prisma.setting.findMany({
        where: { key: { startsWith: PREFIX } },
        select: { key: true, value: true }
    });
    const dead: string[] = [];
    const live: WifiLinkSummary[] = [];
    for (const row of rows) {
        const link = parse(row.value);
        if (!link || !linkLive(link, now)) {
            dead.push(row.key);
            continue;
        }
        if (link.routerId !== routerId || link.networkId !== networkId) continue;
        live.push({
            id: idOf(row.key),
            createdAt: link.createdAt,
            expiresAt: link.expiresAt,
            oneTime: link.oneTime
        });
    }
    if (dead.length > 0) {
        await prisma.setting.deleteMany({ where: { key: { in: dead } } });
        forgetSettingReads();
    }
    return live.sort((a, b) => b.createdAt - a.createdAt);
}

export class WifiShareRefusal extends Error {
    constructor(readonly code: "missing" | "tooMany") {
        super(code);
    }
}

/** Makes a link; the token comes back once and is not kept. */
export async function createLink(input: {
    routerId: string;
    networkId: string;
    actorId: string;
    ttl: WifiLinkTtl;
    oneTime: boolean;
    now?: number;
}): Promise<{ token: string; id: string; expiresAt: number }> {
    const now = input.now ?? Date.now();
    if (!(await wifiCredentials(input.routerId, input.networkId)))
        throw new WifiShareRefusal("missing");
    const held = await listLinks(input.routerId, input.networkId, now);
    if (held.length >= MOST_LINKS_PER_NETWORK) throw new WifiShareRefusal("tooMany");
    const token = randomBytes(32).toString("base64url");
    const link: WifiLink = {
        routerId: input.routerId,
        networkId: input.networkId,
        createdBy: input.actorId,
        createdAt: now,
        expiresAt: now + WIFI_LINK_TTLS[input.ttl],
        oneTime: input.oneTime,
        openedAt: null
    };
    await setSetting(keyOf(token), JSON.stringify(link));
    return { token, id: idOf(keyOf(token)), expiresAt: link.expiresAt };
}

/** Takes a link back. False when it is not one of this network's. */
export async function revokeLink(
    routerId: string,
    networkId: string,
    id: string
): Promise<boolean> {
    if (!/^[0-9a-f]{16}$/.test(id)) return false;
    const rows = await prisma.setting.findMany({
        where: { key: { startsWith: PREFIX + id } },
        select: { key: true, value: true }
    });
    const mine = rows.filter((row) => {
        const link = parse(row.value);
        return link?.routerId === routerId && link.networkId === networkId;
    });
    if (mine.length === 0) return false;
    await prisma.setting.deleteMany({ where: { key: { in: mine.map((row) => row.key) } } });
    forgetSettingReads();
    return true;
}

/** What the public page needs before anything is shown; null for a dead link. */
export async function peekLink(
    token: string,
    now: number = Date.now()
): Promise<{ oneTime: boolean; expiresAt: number } | null> {
    const link = parse(await getSetting(keyOf(token)));
    if (!link || !linkLive(link, now)) return null;
    if (!(await wifiCredentials(link.routerId, link.networkId))) return null;
    return { oneTime: link.oneTime, expiresAt: link.expiresAt };
}

/**
 * Opens a link: the network's name and password, or null when it is dead. A
 * one-time link is spent here, atomically.
 */
export async function openLink(
    token: string,
    now: number = Date.now()
): Promise<WifiShareCredentials | null> {
    const key = keyOf(token);
    const raw = await getSetting(key);
    const link = parse(raw);
    if (!raw || !link || !linkLive(link, now)) return null;
    const credentials = await wifiCredentials(link.routerId, link.networkId);
    if (!credentials) return null;
    if (link.oneTime) {
        const spent = await prisma.setting.updateMany({
            where: { key, value: raw },
            data: { value: JSON.stringify({ ...link, openedAt: now }) }
        });
        forgetSettingReads();
        if (spent.count !== 1) return null;
    }
    return credentials;
}
