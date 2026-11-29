"use server";

import { requireAdmin } from "@/lib/session";
import { getAuthMailStatus } from "@/lib/auth-mail";
import { getInstanceSecurity } from "@/lib/instance-security";
import { playerAddressesShared } from "@/lib/player-address-policy";
import { phoneSenderReady } from "@/lib/messaging/code-senders";
import { chatE2eeEnabled } from "@/lib/chat/e2ee/flag";
import { pilotOverview } from "@/lib/chat/e2ee/pilot";
import { getCaptchaConfig } from "@/lib/captcha/providers";
import { passwordMigrationCounts } from "@/lib/chat/e2ee/opaque-service";
import { migratedConversations, migrationProgress } from "@/lib/chat/e2ee/legacy-migration";

/** The sign-in rules and what they depend on, asked for after the paint. */
export async function loadSecurityAdminAction() {
    await requireAdmin();
    const [policy, mail, addressesShared, phoneReady, passwords, chatMigration, chatE2ee, captcha] = await Promise.all([
        getInstanceSecurity(),
        getAuthMailStatus(),
        playerAddressesShared(),
        // A phone is confirmed with a WhatsApp or SMS code, so requiring one needs a sender.
        phoneSenderReady(),
        passwordMigrationCounts(),
        // Existing chats moving to sealed; shown once it is on for everyone (a pilot lists its chats in its own card).
        chatE2eeEnabled().then((shown) =>
            shown ? Promise.all([migrationProgress(), migratedConversations()]).then(([progress, conversations]) => ({ progress, conversations })) : null
        ),
        pilotOverview(),
        // The check that runs now; never its secret, only whether one is kept.
        getCaptchaConfig().then(({ provider, siteKey, projectId, secret }) => ({ provider, siteKey, projectId, hasSecret: secret !== null }))
    ]);
    return { policy, mailReady: mail.channelId !== null, addressesShared, phoneReady, passwords, chatMigration, chatE2ee, captcha };
}
