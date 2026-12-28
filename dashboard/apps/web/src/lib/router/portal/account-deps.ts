/**
 * The real reads behind the portal's account half: the user table, the rate
 * limiter, the secret its tokens are sealed with and the notice sent once a
 * device is let on. Nothing here checks a password or opens a session.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { loadEnv } from "@polaris/config";
import { notify } from "@/lib/notifications/dispatch";
import { rateLimit } from "@/lib/rate-limit-service";
import { wordsFor } from "@/lib/notifications/notice-words";
import { advancedProtectionEnrolled, securityProfileRequiresKey } from "@polaris/auth";

export interface AccountRow {
    readonly id: string;
    readonly name: string;
    readonly email: string;
    readonly bannedAt: Date | null;
}

export interface AccountDeps {
    byId(id: string): Promise<AccountRow | null>;
    /**
     * Whether the account is shut down (lockdown) or only opens with a key: a
     * remembered device is let back in with no sign-in at all, so neither may be.
     */
    closed(userId: string): Promise<boolean>;
    /** Counts one attempt; false once the limit is over. */
    allow(key: string, limit: number, windowMs: number): Promise<boolean>;
    secret(): string;
    now(): number;
    /** Tells the account it was used to join a guest network. Never fails. */
    announce(userId: string, joined: { network: string; mac: string; ip: string }): Promise<void>;
}

const select = { id: true, name: true, email: true, bannedAt: true } as const;

export function realAccountDeps(): AccountDeps {
    return {
        byId: (id) => prisma.user.findUnique({ where: { id }, select }),
        closed: async (userId) => {
            const security = await prisma.userSecurity.findUnique({
                where: { userId },
                select: { lockdownAt: true }
            });
            return (
                security?.lockdownAt != null ||
                (await advancedProtectionEnrolled(userId)) ||
                (await securityProfileRequiresKey(userId))
            );
        },
        allow: async (key, limit, windowMs) => (await rateLimit(key, limit, windowMs)).ok,
        announce: async (userId, joined) => {
            try {
                const t = await wordsFor(userId, "notices");
                await notify({
                    userId,
                    event: "account.guest-network.joined",
                    title: t("guestNetwork.joined", { network: joined.network }),
                    body: [joined.ip, joined.mac].filter(Boolean).join(" - "),
                    href: "/account/sessions"
                });
            } catch (error) {
                console.error("polaris: a guest network notice was not sent:", error);
            }
        },
        secret: () => loadEnv().POLARIS_AUTH_SECRET,
        now: () => Date.now()
    };
}
