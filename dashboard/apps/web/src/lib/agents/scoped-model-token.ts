/**
 * The signed, run-scoped keys a job calls its model with.
 *
 * An id signed with the app secret every install already has, under a label of
 * its own so no other signed value can stand in for it, and optionally an
 * expiry inside the signature. Nothing stores it: the job's environment holds
 * it and the compatible API derives it again, accepting it only while the row
 * it names says the work is still going. A review pass (`rv.`) and a repository
 * run (`rn.`) both use it.
 *
 * Server-only.
 */

import { createHmac, timingSafeEqual } from "node:crypto";
import { loadEnv } from "@polaris/config";

export interface TokenKind {
    /** The leading marker that tells the kinds apart before any check. */
    prefix: string;
    /** Mixed into the signature, so a key of one kind never verifies as another. */
    label: string;
}

function sign(kind: TokenKind, payload: string): string {
    return createHmac("sha256", loadEnv().POLARIS_AUTH_SECRET).update(`${kind.label}:${payload}`).digest("base64url");
}

/** `<prefix><id>[.<expiry seconds>].<signature>`; the expiry is signed with the id. */
export function mintScopedToken(kind: TokenKind, id: string, expiresAt?: Date): string {
    const payload = expiresAt ? `${id}.${Math.floor(expiresAt.getTime() / 1000)}` : id;
    return `${kind.prefix}${payload}.${sign(kind, payload)}`;
}

/**
 * The id a key names, or null when it is not of this kind, was altered, or is
 * past its expiry. A kind minted without an expiry passes `expires: false`.
 */
export function readScopedToken(kind: TokenKind, token: string, expires: boolean, now = Date.now()): string | null {
    if (!token.startsWith(kind.prefix)) return null;
    const rest = token.slice(kind.prefix.length);
    const dot = rest.lastIndexOf(".");
    if (dot < 1) return null;
    const payload = rest.slice(0, dot);
    const given = Buffer.from(rest.slice(dot + 1));
    const wanted = Buffer.from(sign(kind, payload));
    if (given.length !== wanted.length || !timingSafeEqual(given, wanted)) return null;
    if (!expires) return payload;
    const cut = payload.lastIndexOf(".");
    if (cut < 1) return null;
    const until = Number(payload.slice(cut + 1));
    if (!Number.isFinite(until) || until * 1000 <= now) return null;
    return payload.slice(0, cut);
}
