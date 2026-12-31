/**
 * What proves who is asking to send, and that a tracked address is one Polaris made.
 *
 * Nothing here is stored: each is signed with the master key, so a made-up one is
 * turned away without asking the database anything.
 */

import { loadEnv } from "@polaris/config";
import { createHmac, timingSafeEqual } from "node:crypto";

function sign(what: string, length: number): string {
    return createHmac("sha256", loadEnv().POLARIS_MASTER_KEY)
        .update(`app-mail:${what}`)
        .digest("base64url")
        .slice(0, length);
}

const same = (a: string, b: string) =>
    a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** An id with its dashes taken out, as it travels in addresses and headers. */
export const shortId = (id: string) => id.replaceAll("-", "").toLowerCase();

export function longId(short: string): string {
    return short.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
}

/** The key a project's services send with. Allowing the project again makes another. */
export function senderKey(senderId: string): string {
    const id = Buffer.from(shortId(senderId), "hex").toString("base64url");
    return `pme_${id}_${sign(`sender:${senderId}`, 32)}`;
}

/** What signs the webhook that tells a project about its incoming mail. */
export const webhookSecret = (senderId: string) => `whsec_${sign(`webhook:${senderId}`, 43)}`;

export function readSenderKey(key: string): string | null {
    const match = /^pme_([\w-]{22})_([\w-]{32})$/.exec(key);
    if (!match) return null;
    const hex = Buffer.from(match[1]!, "base64url").toString("hex");
    if (hex.length !== 32) return null;
    const id = longId(hex);
    return same(match[2]!, sign(`sender:${id}`, 32)) ? id : null;
}

/** Signed with the address it leads to, so it can only ever lead there. */
export function clickPath(messageId: string, url: string): string {
    const query = new URLSearchParams({ u: url, s: sign(`click:${messageId}:${url}`, 22) });
    return `/api/email/c/${shortId(messageId)}?${query.toString()}`;
}

export function clickIsOurs(messageId: string, url: string, signature: string): boolean {
    return same(signature, sign(`click:${messageId}:${url}`, 22));
}

export function openPath(messageId: string): string {
    return `/api/email/o/${shortId(messageId)}?s=${sign(`open:${messageId}`, 22)}`;
}

export function openIsOurs(messageId: string, signature: string): boolean {
    return same(signature, sign(`open:${messageId}`, 22));
}
