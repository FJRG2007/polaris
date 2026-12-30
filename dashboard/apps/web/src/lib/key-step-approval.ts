/**
 * Whether another device's approval can get a session past the passkey step.
 * The approval marks the session as key-vouched, which the instance's
 * requirement, advanced protection and the new-device rule all accept
 * (`sessionMeetsKeyRequirement`). Only a Maximum security profile asks for the
 * key itself on this device.
 *
 * Server-only.
 */

import { securityProfileRequiresKey } from "@polaris/auth";
import { canApproveFromBrowser } from "@/lib/device-approval";

export async function approvalMeetsKeyStep(userId: string, sessionId: string): Promise<boolean> {
    if (await securityProfileRequiresKey(userId)) return false;
    return canApproveFromBrowser(userId, { exceptSessionId: sessionId, needsKey: true });
}
