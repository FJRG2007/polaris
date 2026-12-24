/**
 * The real reads behind `account-sign-in.ts`: the user table, better-auth's own
 * password check, the authenticator and recovery codes, and the rate limiter.
 * Nothing here opens a session.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { loadEnv } from "@polaris/config";
import { auth } from "@/lib/auth";
import { rateLimit } from "@/lib/rate-limit-service";
import {
    advancedProtectionEnrolled,
    hashSecret,
    securityProfileRequiresKey,
    spendRecoveryCodeForUser,
    verifyAccountPassword,
    verifyTotpForUser
} from "@polaris/auth";
import type { AccountDeps, AccountRow } from "./account-sign-in";

const select = { id: true, name: true, email: true, bannedAt: true, twoFactorEnabled: true } as const;

/** A column that may be null reads as "no" for the second factor: only a true one arms it. */
const row = (
    found: (Omit<AccountRow, "twoFactorEnabled"> & { twoFactorEnabled: boolean | null }) | null
): AccountRow | null => (found ? { ...found, twoFactorEnabled: found.twoFactorEnabled === true } : null);

export function realAccountDeps(): AccountDeps {
    return {
        byEmail: async (email) => row(await prisma.user.findUnique({ where: { email }, select })),
        byId: async (id) => row(await prisma.user.findUnique({ where: { id }, select })),
        password: (userId, password) => verifyAccountPassword(auth, userId, password),
        burn: async (password) => void (await hashSecret(auth, password)),
        closed: async (userId) => {
            const security = await prisma.userSecurity.findUnique({
                where: { userId },
                select: { lockdownAt: true }
            });
            // A passkey-only account has no use for a password at a page that cannot ask for a key.
            return (
                security?.lockdownAt != null ||
                (await advancedProtectionEnrolled(userId)) ||
                (await securityProfileRequiresKey(userId))
            );
        },
        totp: verifyTotpForUser,
        recovery: spendRecoveryCodeForUser,
        allow: async (key, limit, windowMs) => (await rateLimit(key, limit, windowMs)).ok,
        secret: () => loadEnv().POLARIS_AUTH_SECRET,
        now: () => Date.now()
    };
}
