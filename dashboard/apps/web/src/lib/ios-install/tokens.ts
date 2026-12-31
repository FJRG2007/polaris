/**
 * Short-lived signed links for the requests iOS makes on its own, with no
 * session: the device posting its UDID, the installer fetching the manifest and
 * the app. Stateless, so nothing is stored and nothing has to be swept.
 */

import { z } from "zod";
import { loadEnv } from "@polaris/config";
import { createHmac, timingSafeEqual } from "node:crypto";

export type LinkPurpose = "enroll" | "install";

const claims = z.object({ u: z.string().min(1), p: z.enum(["enroll", "install"]), e: z.number() });

function mac(body: string): Buffer {
    return createHmac("sha256", loadEnv().POLARIS_MASTER_KEY).update(`ios-install:${body}`).digest();
}

export function signLink(userId: string, purpose: LinkPurpose, ttlMs: number, nowMs = Date.now()): string {
    const body = Buffer.from(JSON.stringify({ u: userId, p: purpose, e: nowMs + ttlMs })).toString("base64url");
    return `${body}.${mac(body).toString("base64url")}`;
}

/** The member the link was made for, or null when it is forged, stale or for something else. */
export function readLink(token: string | null, purpose: LinkPurpose, nowMs = Date.now()): string | null {
    const [body, signature, extra] = (token ?? "").split(".");
    if (!body || !signature || extra !== undefined) return null;
    const given = Buffer.from(signature, "base64url");
    const expected = mac(body);
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
    try {
        const parsed = claims.parse(JSON.parse(Buffer.from(body, "base64url").toString("utf8")));
        return parsed.p === purpose && parsed.e > nowMs ? parsed.u : null;
    } catch {
        return null;
    }
}
