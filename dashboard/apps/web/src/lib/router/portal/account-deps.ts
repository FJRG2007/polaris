/**
 * The real reads behind the portal's account half: the user table, the rate
 * limiter and the secret its tokens are sealed with. Signing in itself is the
 * dashboard's own sign-in screen; nothing here checks a password or opens a
 * session.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { loadEnv } from "@polaris/config";
import { rateLimit } from "@/lib/rate-limit-service";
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
        secret: () => loadEnv().POLARIS_AUTH_SECRET,
        now: () => Date.now()
    };
}
