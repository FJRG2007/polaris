/**
 * What both sign-in routes of the portal share: which requests they answer, what
 * is counted, and what follows a proven account.
 *
 * Server-only.
 */

import { clientIp } from "@/lib/request-context";
import { dashboardHosts } from "@/lib/domain-edge";
import { rateLimit } from "@/lib/rate-limit-service";
import { edgeSource } from "@/lib/router/equipment/inform/source";
import type { PortalClient } from "./network-rules";
import type { Identified, SecondStep } from "./identify";
import { grantReturn, sealPortalState } from "./service";
import type { PortalTicket } from "./tokens";

/** How long a password stays good while its second step is answered. */
const STEP_MS = 5 * 60_000;

/** The dashboard's public hostname this arrived on over HTTPS, or null. */
export async function secureHost(headers: Headers): Promise<string | null> {
    if (headers.get("x-forwarded-proto")?.split(",")[0]?.trim() !== "https") return null;
    const host = (headers.get("host") ?? "").toLowerCase().replace(/:443$/, "");
    return (await dashboardHosts()).includes(host) ? host : null;
}

/** The captive browser, as a sign-in judges it. */
export async function portalClient(headers: Headers): Promise<PortalClient> {
    return {
        ip: (await clientIp()) ?? edgeSource(headers),
        userAgent: headers.get("user-agent"),
        brands: headers.get("sec-ch-ua"),
        platform: headers.get("sec-ch-ua-platform")
    };
}

/** Every address and network this is counted against, over or not. */
export async function allowed(limits: { key: string; limit: number; windowMs: number }[]) {
    for (const limit of limits)
        if (!(await rateLimit(limit.key, limit.limit, limit.windowMs)).ok) return false;
    return true;
}

export type NextStep =
    | { kind: "refused"; problem: "credentials" | "useCode" }
    | { kind: "grant"; url: string }
    | { kind: "step"; sealed: string; second: SecondStep };

/** The grant, or the second factor still owed. */
export async function afterIdentified(
    ticket: PortalTicket,
    terms: string,
    who: Identified
): Promise<NextStep> {
    if (!who.ok) return { kind: "refused", problem: "credentials" };
    if (!who.second) return { kind: "grant", url: await grantReturn(ticket, who.userId) };
    if (!who.second.code && !who.second.approval) return { kind: "refused", problem: "useCode" };
    const sealed = await sealPortalState(
        {
            kind: "step",
            r: ticket.r,
            n: ticket.n,
            mac: ticket.mac,
            user: who.userId,
            terms,
            code: who.second.code,
            approval: who.second.approval
        },
        STEP_MS
    );
    return { kind: "step", sealed, second: who.second };
}
