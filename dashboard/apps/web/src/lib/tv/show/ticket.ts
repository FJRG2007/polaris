/**
 * The proof a TV's Polaris page carries instead of a session or the TV's key.
 *
 * Two of them, signed with different labels so one can never pass as the other:
 * `open` is the ticket in the address the TV is given (in the fragment, which a
 * browser never sends to a server, so no log holds it), good for two minutes and
 * once; `view` is the HttpOnly cookie it is exchanged for, good while that one
 * show lasts. Both name one show and one TV, and every request re-checks that
 * the show still runs and the TV is still connected.
 *
 * Pure: the key comes in as an argument.
 */

import { z } from "zod";
import { createHmac, timingSafeEqual } from "node:crypto";

export type TicketUse = "open" | "view";

/** How long the ticket in the address is good for. */
export const OPEN_TICKET_MS = 2 * 60_000;

const ticketSchema = z.object({
    show: z.string().uuid(),
    tv: z.string().min(1).max(64),
    until: z.number().int()
});
export type ShowTicket = z.infer<typeof ticketSchema>;

function mac(use: TicketUse, body: string, key: Buffer | string): Buffer {
    return createHmac("sha256", key).update(`polaris-tv-show-${use}\0${body}`).digest();
}

export function signTicket(ticket: ShowTicket, use: TicketUse, key: Buffer | string): string {
    const body = Buffer.from(JSON.stringify(ticket)).toString("base64url");
    return `${body}.${mac(use, body, key).toString("base64url")}`;
}

/** What a ticket says, or null for one forged, mangled, meant for something else or past its end. */
export function verifyTicket(
    token: string,
    use: TicketUse,
    key: Buffer | string,
    now = Date.now()
): ShowTicket | null {
    const [body, proof, ...extra] = token.split(".");
    if (!body || !proof || extra.length > 0) return null;
    const given = Buffer.from(proof, "base64url");
    const expected = mac(use, body, key);
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
    try {
        const parsed = ticketSchema.safeParse(
            JSON.parse(Buffer.from(body, "base64url").toString("utf8"))
        );
        return parsed.success && parsed.data.until > now ? parsed.data : null;
    } catch {
        return null;
    }
}
