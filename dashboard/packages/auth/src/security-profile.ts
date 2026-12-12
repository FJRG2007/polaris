/**
 * Reading and writing the security profile an account is held to.
 *
 * The rules themselves are pure and live in `@polaris/core`; this is the one
 * place they meet the database, so the sign-in hooks here and the session guard
 * in the app read the same answer.
 */

import { prisma } from "@polaris/db";
import {
    accountSecurityProfile,
    parseStoredSecurityProfile,
    SECURITY_PROFILE_SETTING_KEY,
    strictestSecurityProfile,
    trustedPassOutlived,
    type ActiveSecurityProfile,
    type SecurityProfileLevel
} from "@polaris/core";

/** The instance's profile, or none. An unreadable row reads as none. */
export async function readInstanceSecurityProfile(): Promise<ActiveSecurityProfile | null> {
    const row = await prisma.setting.findUnique({
        where: { key: SECURITY_PROFILE_SETTING_KEY },
        select: { value: true }
    });
    return parseStoredSecurityProfile(row?.value);
}

/** The profile the owner chose for their own account, or none. */
export async function readAccountSecurityProfile(
    userId: string
): Promise<ActiveSecurityProfile | null> {
    const row = await prisma.userSecurity.findUnique({
        where: { userId },
        select: { securityProfile: true, securityProfileAt: true }
    });
    return accountSecurityProfile(row?.securityProfile, row?.securityProfileAt);
}

/** The profile this account is held to: the stricter of the instance's and its own. */
export async function securityProfileFor(userId: string): Promise<ActiveSecurityProfile | null> {
    const [instance, account] = await Promise.all([
        readInstanceSecurityProfile(),
        readAccountSecurityProfile(userId)
    ]);
    return strictestSecurityProfile(instance, account);
}

/**
 * Set or clear the account's own profile. Choosing the level it already holds
 * keeps its `since`, so pressing save twice does not move the moment sessions
 * are measured from.
 */
export async function setAccountSecurityProfile(
    userId: string,
    level: SecurityProfileLevel | null
): Promise<void> {
    const current = await readAccountSecurityProfile(userId);
    if ((current?.level ?? null) === level) return;
    const data = { securityProfile: level, securityProfileAt: level ? new Date() : null };
    await prisma.userSecurity.upsert({
        where: { userId },
        create: { userId, ...data },
        update: data
    });
}

/** Where better-auth's remembered-browser passes are stored. */
const TRUST_PREFIX = "trust-device-";

/**
 * Spend a remembered-browser pass the account's profile no longer honors, so the
 * sign-in it was about to skip the second step on asks for it instead.
 *
 * Measured from when the second step was last answered on that browser: the
 * device's record keeps that moment across better-auth's rotations, and a pass
 * nobody described yet falls back to its own row. Nothing else changes - the
 * person answers the second step once and may remember the browser again.
 *
 * Returns whether a pass was spent. Never throws: a sign-in must not fail
 * because this could not be decided, and a pass left alone is the old behavior.
 */
export async function spendOutlivedTrustedPass(identifier: string): Promise<boolean> {
    if (!identifier.startsWith(TRUST_PREFIX)) return false;
    try {
        const pass = await prisma.verification.findFirst({
            where: { identifier, expiresAt: { gt: new Date() } },
            select: { id: true, value: true, createdAt: true }
        });
        if (!pass) return false;
        const userId = pass.value;
        const profile = await securityProfileFor(userId);
        if (!profile) return false;
        const device = await prisma.trustedDevice.findUnique({
            where: { identifier },
            select: { userId: true, createdAt: true }
        });
        const answeredAt = device && device.userId === userId ? device.createdAt : pass.createdAt;
        if (!trustedPassOutlived(profile, answeredAt)) return false;
        await prisma.$transaction([
            prisma.verification.deleteMany({ where: { id: pass.id } }),
            prisma.trustedDevice.deleteMany({ where: { identifier, userId } })
        ]);
        return true;
    } catch (error) {
        console.error("trusted pass not checked against the security profile:", error);
        return false;
    }
}
