/**
 * The short-lived address a TV is handed to fetch what is being cast.
 *
 * A TV has no Polaris session, so what it fetches carries its own proof: a
 * signed token naming the person who started the cast, the one thing it may read
 * and when it stops working. The route that serves it re-checks that person's
 * access on every request, so a grant is never more than they already had.
 *
 * Pure: the key comes in as an argument.
 */

import { z } from "zod";
import { normalizeRelPath } from "@polaris/core";
import { createHmac, timingSafeEqual } from "node:crypto";

/** An app's own route, as a path and query: under `/api/`, nothing that climbs
 *  out of it, and no scheme or host to be taken for another address. */
const appRoutePath = z
    .string()
    .min(6)
    .max(400)
    .regex(/^\/api\/[A-Za-z0-9._~%/-]+(\?[A-Za-z0-9._~%=&+-]*)?$/)
    .refine((path) => {
        try {
            return !decodeURIComponent(path.split("?")[0]!).split("/").some((part) => part === ".." || part === ".");
        } catch {
            return false;
        }
    });

export const castSourceSchema = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("drive"), connection: z.string().min(1).max(100), path: z.string().min(1).max(2000) }),
    // A stream an installed app serves: the app says where, and the route is the
    // app's own, read as the person casting it (see `readSource`).
    z.object({ kind: z.literal("app"), path: appRoutePath, live: z.boolean().default(false) })
]);
export type CastSource = z.infer<typeof castSourceSchema>;

export interface CastGrant {
    /** Who started it. */
    readonly user: string;
    /** The cast session it belongs to, so stopping the session ends the grant. */
    readonly session: string;
    readonly source: CastSource;
    /** Expiry, milliseconds since the epoch. */
    readonly until: number;
}

const b64 = (value: Buffer | string): string => Buffer.from(value).toString("base64url");

function mac(body: string, key: Buffer | string): Buffer {
    return createHmac("sha256", key).update(`polaris-cast-grant\0${body}`).digest();
}

export function signGrant(grant: CastGrant, key: Buffer | string): string {
    const body = b64(JSON.stringify(grant));
    return `${body}.${b64(mac(body, key))}`;
}

/** The grant a token carries, or null for one forged, mangled or past its end. */
export function verifyGrant(token: string, key: Buffer | string, now = Date.now()): CastGrant | null {
    const [body, proof, ...extra] = token.split(".");
    if (!body || !proof || extra.length > 0) return null;
    const given = Buffer.from(proof, "base64url");
    const expected = mac(body, key);
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
    try {
        const raw = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as Record<string, unknown>;
        const source = castSourceSchema.safeParse(raw.source);
        if (!source.success || typeof raw.user !== "string" || typeof raw.session !== "string") return null;
        if (typeof raw.until !== "number" || raw.until <= now) return null;
        return { user: raw.user, session: raw.session, source: source.data, until: raw.until };
    } catch {
        return null;
    }
}

/** The Polaris route a source is read through, as a path and query. */
export function internalPath(source: CastSource): string {
    if (source.kind === "drive") {
        const path = normalizeRelPath(source.path);
        const query = new URLSearchParams({ c: source.connection, p: path, disposition: "inline" });
        return `/api/drive/download?${query.toString()}`;
    }
    return source.path;
}

/** The last path segment a TV sees, which players use to guess the format. */
export function mediaFileName(source: CastSource, title: string): string {
    const base = source.kind === "drive" ? (source.path.split("/").pop() ?? title) : `${title || "stream"}.mp4`;
    return base.replace(/[^A-Za-z0-9._-]+/g, "_").slice(0, 120) || "media";
}
