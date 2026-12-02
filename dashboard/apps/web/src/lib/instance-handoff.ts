/**
 * Carrying a signed-in session to another address of this same Polaris.
 *
 * A session cookie belongs to the origin it was set on, so a tab that moves from
 * the public domain to the LAN name when the internet drops would land on the
 * sign-in page. Instead, while the domain still answers, the tab asks for one
 * ticket per other address (`POST /api/instance/handoff`) and keeps it. When it
 * moves - only to an address that proved it is this instance
 * (`@polaris/core/instance-fallback`) - it posts the ticket there, and that
 * address exchanges it for a session cookie of its own
 * (`POST /api/instance/handoff/redeem`). The same pattern as a SSO "token
 * exchange": a short-lived, audience-bound, single-use grant, never the cookie.
 *
 * A ticket is:
 *
 * - **origin-bound**: it names the one address it may be redeemed on;
 * - **session-bound**: it names the session that asked for it, which must still be
 *   alive when it is redeemed, so signing out or revoking that session kills every
 *   ticket it minted;
 * - **browser-bound**: it is redeemed only by a browser that sends the same
 *   browser and system the asking session recorded (`sameBrowser`), so a ticket that left
 *   the device it was minted on does not open a session anywhere else;
 * - **short-lived** (`HANDOFF_TTL_MS`) and **single-use** (its nonce is consumed
 *   in the database, atomically);
 * - **MACed** with a key derived from the instance's own private key, so no
 *   setting and no `.env` value is involved, and it works on every install.
 *
 * Nothing here decides where a ticket may be sent; the client does that, from the
 * signed challenge, and never sends one to an address that did not prove itself.
 */

import { z } from "zod";
import { bindingBreach, describeClient, isHandheld } from "@polaris/core";
import { createHash, createHmac, randomBytes, timingSafeEqual, type KeyObject } from "node:crypto";

/** How long a minted ticket may wait to be used. Long enough to outlast an outage
 *  that starts right after it was minted; the tab mints a new one well before. */
export const HANDOFF_TTL_MS = 8 * 60 * 60_000;
/** How often a tab asks for fresh tickets while the domain answers. */
export const HANDOFF_REFRESH_MS = 20 * 60_000;
/** Domain separation: the derived key MACs tickets and nothing else. */
const CONTEXT = "polaris-handoff-v1";
/** Upper bound on a ticket's length, so a junk field is refused before any work. */
export const TICKET_MAX = 1024;

/** What a ticket says, once its MAC checked. */
export interface HandoffGrant {
    readonly userId: string;
    readonly sessionId: string;
    readonly origin: string;
    readonly nonce: string;
    readonly expiresAt: number;
}

const Payload = z.object({
    v: z.literal(1),
    u: z.string().min(1).max(64),
    s: z.string().min(1).max(64),
    o: z.string().min(1).max(300),
    e: z.number().int().positive(),
    n: z.string().regex(/^[A-Za-z0-9_-]{22,64}$/)
});

/** The MAC key, derived from the instance's private key (never stored). */
export function handoffKey(privateKey: KeyObject): Buffer {
    const der = privateKey.export({ format: "der", type: "pkcs8" });
    return createHash("sha256").update(`${CONTEXT}\n`).update(der).digest();
}

function mac(key: Buffer, payload: string): Buffer {
    return createHmac("sha256", key).update(`${CONTEXT}\n${payload}`).digest();
}

/** Mint a ticket for `origin`, on behalf of the session that asked. */
export function mintTicket(
    key: Buffer,
    grant: { userId: string; sessionId: string; origin: string },
    now: number = Date.now()
): { ticket: string; expiresAt: number } {
    const expiresAt = now + HANDOFF_TTL_MS;
    const payload = Buffer.from(
        JSON.stringify({
            v: 1,
            u: grant.userId,
            s: grant.sessionId,
            o: grant.origin,
            e: expiresAt,
            n: randomBytes(24).toString("base64url")
        })
    ).toString("base64url");
    return { ticket: `${payload}.${mac(key, payload).toString("base64url")}`, expiresAt };
}

/**
 * Read a ticket presented on `origin`. Null for anything that is not a ticket this
 * instance minted for this origin and still in date. The MAC is compared in
 * constant time, before the payload is parsed. Does not consume it.
 */
export function readTicket(
    key: Buffer,
    ticket: unknown,
    origin: string,
    now: number = Date.now()
): HandoffGrant | null {
    if (typeof ticket !== "string" || ticket.length > TICKET_MAX) return null;
    const [payload, tag, extra] = ticket.split(".");
    if (!payload || !tag || extra !== undefined) return null;
    const expected = mac(key, payload);
    const given = Buffer.from(tag, "base64url");
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
    let parsed: z.infer<typeof Payload>;
    try {
        const result = Payload.safeParse(JSON.parse(Buffer.from(payload, "base64url").toString("utf8")));
        if (!result.success) return null;
        parsed = result.data;
    } catch {
        return null;
    }
    if (parsed.o !== origin || parsed.e <= now) return null;
    return { userId: parsed.u, sessionId: parsed.s, origin: parsed.o, nonce: parsed.n, expiresAt: parsed.e };
}

/**
 * Where to land after the exchange: a path on this same origin, or `/`. Never an
 * absolute or protocol-relative URL, so the redeem route is not an open redirect.
 */
export function landingPath(value: unknown): string {
    if (typeof value !== "string" || value.length > 2048) return "/";
    if (!value.startsWith("/") || value.startsWith("//") || value.startsWith("/\\")) return "/";
    if (/[\u0000-\u001f\\]/.test(value)) return "/";
    return value;
}

/** The origins a ticket may be minted for: https alternates other than this one. */
export function handoffTargets(addresses: readonly string[], here: string): string[] {
    return addresses.filter((origin) => origin !== here && origin.startsWith("https://"));
}

/** A browser as a session recorded it, or as a request announces it. */
export interface BrowserClaim {
    readonly userAgent: string | null;
    readonly userAgentBrands: string | null;
    readonly userAgentPlatform: string | null;
}

/**
 * Whether the browser presenting a ticket is the one whose session asked for it,
 * by the comparison that binds a session to its client (`bindingBreach`) plus the
 * system, both read the way every screen names a device, so a browser that
 * updated itself in between is still the same browser. An asking
 * session whose browser was never recorded has nothing to compare against and is
 * not refused for it.
 */
export function sameBrowser(asker: BrowserClaim | null, presented: BrowserClaim): boolean {
    if (!asker?.userAgent) return true;
    const was = describeClient(asker.userAgent, asker.userAgentBrands, asker.userAgentPlatform);
    const here = describeClient(presented.userAgent, presented.userAgentBrands, presented.userAgentPlatform);
    const breach = bindingBreach(
        { bindClient: true, pinScope: "off", pinThisSession: null },
        {
            os: was.os,
            browser: was.browser,
            claimedOs: was.claimedOs,
            claimedBrowser: was.claimedBrowser,
            brandHinted: asker.userAgentBrands !== null,
            platformHinted: asker.userAgentPlatform !== null,
            ip: null,
            handheld: isHandheld(was.os)
        },
        {
            os: here.os,
            browser: here.browser,
            claimedOs: here.claimedOs,
            claimedBrowser: here.claimedBrowser,
            brandHinted: presented.userAgentBrands !== null,
            platformHinted: presented.userAgentPlatform !== null,
            ip: null
        }
    );
    if (breach !== null) return false;
    // The client binding lets the system differ, since a browser claims whatever
    // system it is asked to over a session's life. A move takes seconds, so here
    // a system that reads differently on both sides is another device.
    const known = (os: string) => os !== "Unknown OS";
    return !(known(was.os) && known(here.os) && was.os !== here.os);
}
