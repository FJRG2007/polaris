/**
 * The loosest an account's own security profile may be: the instance's profile,
 * tightened by the instance policy's own demands (always asking for the second
 * step, requiring a second factor, requiring passkey sign-ins). The account
 * screen locks the rules it sets and the action refuses anything looser.
 */

import { getInstanceSecurity } from "@/lib/instance-security";
import {
    phishingResistantApplies,
    securityProfileFloor,
    type SecurityProfileRules
} from "@polaris/core";
import { getInstanceAlwaysAsk, getInstanceSecurityProfile } from "@/lib/security-profile";

export async function accountSecurityFloor(isAdmin: boolean): Promise<SecurityProfileRules> {
    const [instance, alwaysAsk, policy] = await Promise.all([
        getInstanceSecurityProfile(),
        getInstanceAlwaysAsk(),
        getInstanceSecurity()
    ]);
    return securityProfileFloor(instance, {
        alwaysAsk,
        secondFactor: policy.requireSecondFactor,
        phishingResistant: phishingResistantApplies(policy.requirePhishingResistant, isAdmin)
    });
}
