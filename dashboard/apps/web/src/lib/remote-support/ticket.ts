/**
 * The one-shot ticket that admits one end of a remote-support session to the
 * relay (`support-relay.mjs` in the WebSocket sidecar).
 *
 * A browser cannot set an Authorization header on a WebSocket, so both ends
 * offer the ticket as the subprotocol, as the terminal relay's viewer does. It
 * names the session, the account and the role, is signed with a key derived
 * from the instance's auth secret (which nothing outside this server holds),
 * lives one minute and is spent on first use across every node
 * (`spendSupportTicket`). The relay reads nothing in it; the web app checks it
 * when the relay asks.
 *
 * Server-only.
 */

import { z } from "zod";
import { prisma } from "@polaris/db";
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { SUPPORT_ROLES, SUPPORT_SOCKET_PATH } from "@polaris/core/support-protocol";

/** How long a ticket admits its socket for. */
export const SUPPORT_TICKET_MS = 60_000;

export const supportTicketClaimsSchema = z.object({
    v: z.literal(1),
    /** The SupportSession. */
    sid: z.string().uuid(),
    uid: z.string().uuid(),
    role: z.enum(SUPPORT_ROLES),
    /** Spent on first use. */
    jti: z.string().uuid(),
    exp: z.number().int().positive()
});

export type SupportTicketClaims = z.infer<typeof supportTicketClaimsSchema>;

function ticketKey(secret: string): Buffer {
    return createHmac("sha256", secret).update("polaris remote-support ticket v1").digest();
}

function authSecret(): string {
    const secret = process.env.POLARIS_AUTH_SECRET ?? "";
    if (!secret) throw new Error("POLARIS_AUTH_SECRET is not set");
    return secret;
}

/** A signed ticket, `body.mac`, both base64url: the characters a subprotocol token may carry. */
export function signSupportTicket(
    claims: Pick<SupportTicketClaims, "sid" | "uid" | "role">,
    secret: string,
    now = Date.now()
): string {
    const full: SupportTicketClaims = {
        v: 1,
        ...claims,
        jti: randomUUID(),
        exp: now + SUPPORT_TICKET_MS
    };
    const body = Buffer.from(JSON.stringify(full), "utf8").toString("base64url");
    const mac = createHmac("sha256", ticketKey(secret)).update(body).digest("base64url");
    return `${body}.${mac}`;
}

/** The claims of a ticket whose signature holds and that has not expired; null otherwise. Does not spend it. */
export function readSupportTicket(
    token: string,
    secret: string,
    now = Date.now()
): SupportTicketClaims | null {
    if (token.length > 1024) return null;
    const [body, mac, extra] = token.split(".");
    if (!body || !mac || extra !== undefined) return null;
    const expected = createHmac("sha256", ticketKey(secret)).update(body).digest();
    let given: Buffer;
    try {
        given = Buffer.from(mac, "base64url");
    } catch {
        return null;
    }
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
    let json: unknown;
    try {
        json = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    } catch {
        return null;
    }
    const parsed = supportTicketClaimsSchema.safeParse(json);
    if (!parsed.success || parsed.data.exp <= now) return null;
    return parsed.data;
}

/**
 * Spend a ticket's id. True the first time on any node: the row is keyed by the
 * id, so a second insert fails, and it expires with the rate-limit counters it
 * sits beside (swept with them).
 */
export async function spendSupportTicket(claims: SupportTicketClaims): Promise<boolean> {
    try {
        await prisma.rateLimitCounter.create({
            data: {
                key: `remote-support.ticket:${claims.jti}`,
                count: 1,
                windowStart: new Date(),
                expiresAt: new Date(claims.exp)
            }
        });
        return true;
    } catch {
        return false;
    }
}

/** A ticket for one end of a session the caller has already been allowed into. */
export function mintSupportTicket(claims: Pick<SupportTicketClaims, "sid" | "uid" | "role">): {
    token: string;
    path: string;
    expiresAt: number;
} {
    const now = Date.now();
    return {
        token: signSupportTicket(claims, authSecret(), now),
        path: SUPPORT_SOCKET_PATH,
        expiresAt: now + SUPPORT_TICKET_MS
    };
}

/**
 * The keyed hash a rendezvous is stored and found under. Four digits are not a
 * secret, but the key keeps the table from being a list of live codes to
 * anybody holding a backup of it.
 */
export function hashSupportRendezvous(rendezvous: string): string {
    const key = createHmac("sha256", authSecret())
        .update("polaris remote-support rendezvous v1")
        .digest();
    return createHmac("sha256", key).update(rendezvous).digest("base64url");
}
