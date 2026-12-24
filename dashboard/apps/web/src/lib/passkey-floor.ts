/**
 * How many passkeys an account must keep able to sign in: two under advanced
 * protection, which always keeps a spare, one where the instance requires a key,
 * none otherwise. Removing a passkey and turning one off are both held to it,
 * and the screen reads it to say why the button is off.
 */

import { phishingResistantRequiredFor } from "@/lib/instance-security";
import { ADVANCED_PROTECTION_MIN_PASSKEYS, advancedProtectionEnrolled } from "@polaris/auth";

export async function passkeyFloor(userId: string): Promise<{ floor: number; advanced: boolean }> {
    if (await advancedProtectionEnrolled(userId)) {
        return { floor: ADVANCED_PROTECTION_MIN_PASSKEYS, advanced: true };
    }
    return { floor: (await phishingResistantRequiredFor(userId)) ? 1 : 0, advanced: false };
}
