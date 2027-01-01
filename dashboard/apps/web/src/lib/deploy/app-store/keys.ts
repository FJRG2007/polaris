/**
 * Who may use an environment's store: the key its services are handed.
 *
 * Signed with the master key and naming its environment, like the keys feature
 * flags are read with, so a made-up one costs no query. What the database does
 * have to say - that the project still has the store on, and which key is the
 * current one - is held for a moment, because an app asks on every request it
 * serves.
 */

import { prisma } from "@polaris/db";
import { loadEnv } from "@polaris/config";
import { createHmac, timingSafeEqual } from "node:crypto";

/** How long a replaced key still answers, so what is running keeps its data until
 *  it is deployed again. */
export const OLD_KEY_MS = 24 * 60 * 60_000;
const FRESH_MS = 2_000;
const MAX_HELD = 500;

const sign = (what: string) =>
    createHmac("sha256", loadEnv().POLARIS_MASTER_KEY)
        .update(`app-store:${what}`)
        .digest("base64url")
        .slice(0, 32);

const same = (a: string, b: string) =>
    a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** An environment's id as it travels in keys and addresses, and back. */
export const shortId = (id: string) => Buffer.from(id.replaceAll("-", ""), "hex").toString("base64url");
export function longId(short: string): string | null {
    if (!/^[\w-]{22}$/.test(short)) return null;
    const hex = Buffer.from(short, "base64url").toString("hex");
    return hex.length === 32 ? hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5") : null;
}

export function storeKeyOf(environmentId: string, version: number): string {
    return `pst_${shortId(environmentId)}_${version}_${sign(`key:${environmentId}:${version}`)}`;
}

function readKey(key: string): { environmentId: string; version: number } | null {
    const match = /^pst_([\w-]{22})_(\d{1,9})_([\w-]{32})$/.exec(key);
    const environmentId = match && longId(match[1]!);
    if (!environmentId) return null;
    const version = Number(match[2]);
    return same(match[3]!, sign(`key:${environmentId}:${version}`)) ? { environmentId, version } : null;
}

interface Held {
    readonly version: number;
    readonly rotatedAt: number | null;
    readonly readAt: number;
}
const held = new Map<string, Held | null>();

async function current(environmentId: string): Promise<Held | null> {
    const before = held.get(environmentId);
    if (before && Date.now() - before.readAt < FRESH_MS) return before;
    const row = await prisma.environment.findUnique({
        where: { id: environmentId },
        select: { storeKeyVersion: true, storeKeyRotatedAt: true, project: { select: { appStore: true } } }
    });
    if (!row?.project.appStore) {
        held.delete(environmentId);
        return null;
    }
    const now = {
        version: row.storeKeyVersion,
        rotatedAt: row.storeKeyRotatedAt?.getTime() ?? null,
        readAt: Date.now()
    };
    if (held.size >= MAX_HELD) held.delete(held.keys().next().value!);
    held.set(environmentId, now);
    return now;
}

/** The environment a key speaks for, or null when it is not one of ours, was
 *  replaced, or the store was turned off. */
export async function environmentWithKey(key: string): Promise<string | null> {
    const claim = readKey(key);
    const now = claim && (await current(claim.environmentId));
    if (!claim || !now) return null;
    const justReplaced =
        claim.version === now.version - 1 && now.rotatedAt !== null && Date.now() - now.rotatedAt < OLD_KEY_MS;
    return claim.version === now.version || justReplaced ? claim.environmentId : null;
}

/** Proves an address was made here for this file, until then. */
export function linkSignature(environmentId: string, name: string, expiresAt: number): string {
    return sign(`link:${environmentId}:${expiresAt}:${name}`);
}

export function linkHolds(environmentId: string, name: string, expiresAt: number, signature: string): boolean {
    return expiresAt * 1000 > Date.now() && same(signature, linkSignature(environmentId, name, expiresAt));
}

/** For a test: forget what is held. */
export function forgetStoreKeys(): void {
    held.clear();
}
