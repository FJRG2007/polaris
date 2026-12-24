/**
 * A remote desktop opened "Direct from this computer": the page asks this app
 * to dial the computer itself (through the person's own network, e.g. their
 * Tailscale) when the Polaris server cannot reach it. Everything here is pure,
 * with its tests; the sockets live in main/remote-desktop-gateway.ts.
 */

import { z } from "zod";

/** A host name or address: no scheme, path, credentials or whitespace. */
const host = z
    .string()
    .trim()
    .min(1)
    .max(253)
    .regex(/^[^\s/\@?#]+$/);

export const remoteDesktopTarget = z.object({
    protocol: z.enum(["rdp", "vnc"]),
    host,
    port: z.number().int().min(1).max(65535)
});

export type RemoteDesktopTarget = z.infer<typeof remoteDesktopTarget>;

export type ProbeFailure = "refused" | "timeout" | "unresolved" | "unreachable";

export type ProbeResult = { readonly reachable: true; readonly ms: number } | { readonly reachable: false; readonly reason: ProbeFailure };

/** What `open` answers: the loopback address and the one-time ticket to use on it. */
export type OpenResult = { readonly ok: true; readonly url: string; readonly token: string } | { readonly ok: false; readonly error: "invalid" | "failed" };

/** What a failed dial means, from Node's error code. */
export function probeFailure(error: unknown): ProbeFailure {
    const code = (error as { code?: unknown } | null)?.code;
    if (code === "ECONNREFUSED") return "refused";
    if (code === "ETIMEDOUT") return "timeout";
    if (code === "ENOTFOUND" || code === "EAI_AGAIN") return "unresolved";
    return "unreachable";
}

/** The `host:port` IronRDP and the gateway report, with an IPv6 address bracketed. */
export function hostPort(target: { host: string; port: number }): string {
    return target.host.includes(":") ? `[${target.host}]:${target.port}` : `${target.host}:${target.port}`;
}

/** A ticket outlives the click that asked for it by this much, and no more. */
export const TICKET_TTL_MS = 120_000;
/** At most this many tickets wait at once; the oldest goes first. */
const MAX_TICKETS = 32;

interface Ticket {
    readonly target: RemoteDesktopTarget;
    readonly origin: string;
    readonly expires: number;
}

/**
 * One-time tickets for the loopback gateway. Each is bound to the computer it
 * was issued for and the page origin that asked, so another page on this
 * machine (or another site in a browser) cannot use the gateway to dial
 * anything: it would need a ticket only the Polaris page can get.
 */
export class TicketStore {
    readonly #tickets = new Map<string, Ticket>();

    constructor(private readonly now: () => number = Date.now) {}

    issue(token: string, target: RemoteDesktopTarget, origin: string): void {
        this.#sweep();
        while (this.#tickets.size >= MAX_TICKETS) {
            const oldest = this.#tickets.keys().next().value;
            if (oldest === undefined) break;
            this.#tickets.delete(oldest);
        }
        this.#tickets.set(token, { target, origin, expires: this.now() + TICKET_TTL_MS });
    }

    /** The ticket's computer, once: a ticket that is unknown, late, for another protocol or from another origin is null. */
    redeem(token: string | undefined, protocol: RemoteDesktopTarget["protocol"], origin: string | undefined): RemoteDesktopTarget | null {
        if (!token) return null;
        const ticket = this.#tickets.get(token);
        if (!ticket) return null;
        this.#tickets.delete(token);
        if (ticket.expires <= this.now() || ticket.origin !== origin || ticket.target.protocol !== protocol) return null;
        return ticket.target;
    }

    #sweep(): void {
        const now = this.now();
        for (const [token, ticket] of this.#tickets) if (ticket.expires <= now) this.#tickets.delete(token);
    }
}
