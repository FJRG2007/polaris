/**
 * The account's country and address rules on a portal identification: the same
 * judgment a new dashboard sign-in gets, including an uncorroborated location
 * asking for another factor instead of refusing.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { recordAudit } from "@/lib/audit-service";
import { softenGeoRefusal } from "@/lib/session-guard";
import { evaluateAccountRequest, type RequestClient } from "@/lib/account-rules";

export interface PortalClient extends RequestClient {
    readonly ip: string | null;
}

export async function portalRules(
    userId: string,
    client: PortalClient,
    routerId: string
): Promise<"allow" | "challenge" | "block"> {
    const { ip, ...browser } = client;
    // A captive browser is never a trusted device, and the request being served
    // may be the approver's, so the device is never read from it.
    const decision = await evaluateAccountRequest(userId, ip, browser, undefined, false);
    if (decision.action !== "block") return decision.action;
    if (decision.geo) {
        const user = await prisma.user.findUnique({
            where: { id: userId },
            select: { isAdmin: true, twoFactorEnabled: true }
        });
        const softened = await softenGeoRefusal(decision, {
            userId,
            existingSession: false,
            isAdmin: user?.isAdmin === true,
            twoFactorEnabled: user?.twoFactorEnabled === true
        });
        if (softened) return "challenge";
    }
    await recordAudit({
        actorId: userId,
        action: "account.signin.blocked",
        targetType: "network-equipment",
        targetId: routerId,
        metadata: { reason: decision.source === "enforced" ? "enforced" : "rule", rule: decision.ruleName, ip }
    });
    return "block";
}
