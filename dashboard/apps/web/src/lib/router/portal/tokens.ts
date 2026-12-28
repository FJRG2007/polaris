/**
 * The two signed notes an account sign-in passes between the plain HTTP page on
 * the guest network and the HTTPS page on Polaris's own address. Neither carries
 * a credential.
 *
 * The ticket goes out with the link: which network, and which device the router
 * reports at the address that asked. The grant comes back: that the account
 * proved itself, for that device. It is good for one use, for a short time, and
 * only from the device it names. Pure.
 */

import { z } from "zod";
import { createHmac, timingSafeEqual } from "node:crypto";

export const TICKET_MS = 600_000;
export const GRANT_MS = 120_000;

const ticketSchema = z.object({
    r: z.string(),
    n: z.string(),
    mac: z.string().min(1),
    dst: z.string(),
    exp: z.number()
});
const grantSchema = ticketSchema.extend({ user: z.string().min(1), terms: z.string() });

/** Where the account sign-in page is, for one device: carried back to it by itself. */
const bound = { r: z.string(), n: z.string(), mac: z.string().min(1), exp: z.number() };
const stateSchema = z.discriminatedUnion("kind", [
    // A code on screen, waiting for a signed-in account.
    z.object({ kind: z.literal("device"), ...bound, id: z.string(), code: z.string() }),
    // The password was right; a second step is owed.
    z.object({
        kind: z.literal("step"),
        ...bound,
        user: z.string().min(1),
        terms: z.string(),
        code: z.boolean(),
        approval: z.boolean()
    }),
    // A signed-in device has been asked.
    z.object({
        kind: z.literal("approval"),
        ...bound,
        id: z.string().uuid(),
        number: z.number().int(),
        nonce: z.string().min(1),
        purpose: z.enum(["portal", "portal-web"]),
        terms: z.string()
    })
]);
export type PortalState = z.infer<typeof stateSchema>;

export type PortalTicket = z.infer<typeof ticketSchema>;
export type PortalGrant = z.infer<typeof grantSchema>;
type Kind = "ticket" | "grant" | "state";

const signature = (secret: string, kind: Kind, body: string) =>
    createHmac("sha256", secret).update(`polaris-portal-${kind}\n${body}`).digest("base64url");

function seal(secret: string, kind: Kind, value: object): string {
    const body = Buffer.from(JSON.stringify(value)).toString("base64url");
    return `${body}.${signature(secret, kind, body)}`;
}

function unseal(secret: string, kind: Kind, token: string): unknown {
    const [body, signed, ...extra] = token.split(".");
    if (!body || !signed || extra.length > 0) return null;
    const want = Buffer.from(signature(secret, kind, body));
    const have = Buffer.from(signed);
    if (want.length !== have.length || !timingSafeEqual(want, have)) return null;
    try {
        return JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    } catch {
        return null;
    }
}

export const sealTicket = (secret: string, ticket: PortalTicket) => seal(secret, "ticket", ticket);
export const sealGrant = (secret: string, grant: PortalGrant) => seal(secret, "grant", grant);
export const sealState = (secret: string, state: PortalState) => seal(secret, "state", state);

export function openState(secret: string, token: string, now: number): PortalState | null {
    const parsed = stateSchema.safeParse(unseal(secret, "state", token));
    return parsed.success && parsed.data.exp > now ? parsed.data : null;
}

export function openTicket(secret: string, token: string, now: number): PortalTicket | null {
    const parsed = ticketSchema.safeParse(unseal(secret, "ticket", token));
    return parsed.success && parsed.data.exp > now ? parsed.data : null;
}

export function openGrant(secret: string, token: string, now: number): PortalGrant | null {
    const parsed = grantSchema.safeParse(unseal(secret, "grant", token));
    return parsed.success && parsed.data.exp > now ? parsed.data : null;
}
