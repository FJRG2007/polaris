/**
 * The instance settings every browser scenario starts from: no season over the
 * page, and a password alone signs in. Left at its default, an administrator
 * is kept on the sign-in screen to set up a second factor.
 */

import { prisma } from "@polaris/db";

export async function calmInstance(): Promise<void> {
    const settings: Record<string, string> = {
        // Seasons follow the runner's clock and can cover what is pressed.
        "seasonal.enabled": "off",
        "security.second-factor": JSON.stringify({
            requireSecondFactor: false,
            acceptedFactors: ["totp", "email"],
            challengeConnectionSignIn: false,
            requireLoginApproval: false,
            requirePhishingResistant: "off",
            requirePhone: false,
            secondFactorRiskAccepted: { by: "polar-code e2e seed", at: new Date().toISOString() }
        })
    };
    for (const [key, value] of Object.entries(settings)) {
        await prisma.setting.upsert({ where: { key }, create: { key, value, scope: "global" }, update: { value } });
    }
}
