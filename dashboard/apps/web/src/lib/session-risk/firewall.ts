/**
 * The session risk engine as an input to the firewall.
 *
 * Two things cross over:
 *
 * - An address that just used a stolen session is handed to the firewall as a
 *   browser check for an hour (`challenge`, never a block): it may be a network
 *   the owner shares, and a person passes a browser check on their own while a
 *   script replaying a cookie does not.
 * - `riskyAddresses` names the addresses whose live sessions the engine scores
 *   high, so the firewall's "this address is signed in" leniency does not
 *   extend to a session that is probably not its owner's.
 *
 * Never throws: the session is already ended, which is the part that mattered.
 */

import { prisma } from "@polaris/db";
import type { SessionRiskBreach } from "@polaris/core";
import { publishWafIntel, recordWafBan } from "@/lib/waf-intel-service";

/** How long the browser check stands. */
export const STOLEN_ADDRESS_MS = 60 * 60_000;

export async function reportStolenAddress(
    ip: string | null,
    breach: SessionRiskBreach
): Promise<void> {
    if (!ip) return;
    try {
        // Not an address somebody is still using in good standing: a household or
        // an office shares one, and the operator's own home line is one of them.
        // The session itself is already ended, which is the part that mattered.
        if (await sharedInGoodStanding(ip)) return;
        await recordWafBan({
            ip,
            reason: "ban",
            source: "session-risk",
            note: `Used a stolen session (${breach})`,
            until: new Date(Date.now() + STOLEN_ADDRESS_MS),
            challenge: true
        });
        await publishWafIntel();
    } catch (error) {
        console.error("polaris: stolen-session address not handed to the firewall:", error);
    }
}

/** Whether a live session the risk engine does not score high is on `ip`. */
async function sharedInGoodStanding(ip: string): Promise<boolean> {
    const ordinary = await prisma.sessionState.count({
        where: {
            ip,
            session: { expiresAt: { gt: new Date() } },
            OR: [{ risk: null }, { risk: { level: { not: "high" } } }]
        }
    });
    return ordinary > 0;
}

/**
 * Of `ips`, those where every live session the risk engine scored is scored
 * high. An address with any ordinary session on it - a household, an office -
 * keeps its leniency.
 */
export async function riskyAddresses(ips: readonly string[]): Promise<Set<string>> {
    const wanted = [...new Set(ips.filter(Boolean))];
    if (wanted.length === 0) return new Set();
    try {
        const rows = await prisma.sessionState.findMany({
            where: { ip: { in: wanted }, session: { expiresAt: { gt: new Date() } } },
            select: { ip: true, risk: { select: { level: true } } },
            take: 2000
        });
        const high = new Set<string>();
        const ordinary = new Set<string>();
        for (const row of rows) {
            if (!row.ip) continue;
            (row.risk?.level === "high" ? high : ordinary).add(row.ip);
        }
        for (const ip of ordinary) high.delete(ip);
        return high;
    } catch {
        return new Set();
    }
}
