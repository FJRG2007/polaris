/**
 * Whether another device's approval can get a session past the passkey step.
 * Only the instance's own requirement takes it (it is what `keyVouched` meets):
 * advanced protection, a Maximum profile and the new-device passkey rule ask for
 * a key on this device, and nothing stands in for that.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { canApproveFromBrowser } from "@/lib/device-approval";
import { advancedProtectionEnrolled, securityProfileRequiresKey } from "@polaris/auth";

export async function approvalMeetsKeyStep(userId: string, sessionId: string): Promise<boolean> {
    if (await advancedProtectionEnrolled(userId)) return false;
    if (await securityProfileRequiresKey(userId)) return false;
    const state = await prisma.sessionState.findUnique({
        where: { sessionId },
        select: { newDeviceRule: true }
    });
    if (state?.newDeviceRule === "passkey") return false;
    return canApproveFromBrowser(userId, { exceptSessionId: sessionId, needsKey: true });
}
