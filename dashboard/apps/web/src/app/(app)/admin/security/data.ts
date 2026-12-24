"use server";

import { prisma } from "@polaris/db";
import { requireAdmin } from "@/lib/session";
import { getInstanceAlwaysAsk, getInstanceSecurityProfile } from "@/lib/security-profile";
import { getAuthMailStatus } from "@/lib/auth-mail";
import { getInstanceSecurity } from "@/lib/instance-security";
import { phoneSenderReady } from "@/lib/messaging/code-senders";
import { chatE2eeEnabled } from "@/lib/chat/e2ee/flag";
import { getCaptchaConfig } from "@/lib/captcha/providers";
import { passwordMigrationCounts } from "@/lib/chat/e2ee/opaque-service";
import { migratedConversations, migrationProgress } from "@/lib/chat/e2ee/legacy-migration";
import { getSetting } from "@/lib/setting-store";
import { parseSessionLimitLayer, SESSION_LIMITS_SETTING_KEY } from "@polaris/core";

/** The sign-in rules and what they depend on, asked for after the paint. */
export async function loadSecurityAdminAction() {
    const admin = await requireAdmin();
    const [
        policy,
        mail,
        phoneReady,
        passwords,
        chatMigration,
        captcha,
        profile,
        ownKeys,
        alwaysAsk,
        sessionLimits
    ] = await Promise.all([
        getInstanceSecurity(),
        getAuthMailStatus(),
        // A phone is confirmed with a WhatsApp or SMS code, so requiring one needs a sender.
        phoneSenderReady(),
        passwordMigrationCounts(),
        // Existing chats moving to sealed; shown once it is on for everyone (a pilot lists its chats in Chat's settings).
        chatE2eeEnabled().then((shown) =>
            shown
                ? Promise.all([migrationProgress(), migratedConversations()]).then(
                      ([progress, conversations]) => ({ progress, conversations })
                  )
                : null
        ),
        // The check that runs now; never its secret, only whether one is kept.
        getCaptchaConfig().then(({ provider, siteKey, projectId, secret }) => ({
            provider,
            siteKey,
            projectId,
            hasSecret: secret !== null
        })),
        getInstanceSecurityProfile(),
        // Maximum asks the administrator for a key too, so the screen knows whether they hold one.
        prisma.passkey.count({ where: { userId: admin.id, disabledAt: null } }),
        getInstanceAlwaysAsk(),
        // Read fresh, not from the guard's short-lived copy: this is the screen that changes it.
        getSetting(SESSION_LIMITS_SETTING_KEY).then(parseSessionLimitLayer)
    ]);
    return {
        policy,
        mailReady: mail.channelId !== null,
        phoneReady,
        passwords,
        chatMigration,
        captcha,
        profile: profile?.level ?? ("off" as const),
        ownKey: ownKeys > 0,
        alwaysAsk,
        sessionLimits
    };
}
