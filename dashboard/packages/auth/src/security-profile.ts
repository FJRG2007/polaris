/**
 * Reading and writing the security profile an account is held to.
 *
 * The rules themselves are pure and live in `@polaris/core`; this is the one
 * place they meet the database, so the sign-in hooks here and the session guard
 * in the app read the same answer.
 */

import { prisma } from "@polaris/db";
import { revokeTrustedDevices } from "./two-factor.js";
import {
    accountSecurityProfile,
    ALWAYS_ASK_SECOND_STEP_SETTING_KEY,
    parseAlwaysAskSecondStep,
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

/** Whether the instance asks for the second step on every sign-in. */
export async function readInstanceAlwaysAsk(): Promise<boolean> {
    const row = await prisma.setting.findUnique({
        where: { key: ALWAYS_ASK_SECOND_STEP_SETTING_KEY },
        select: { value: true }
    });
    return parseAlwaysAskSecondStep(row?.value);
}

/** Whether the owner asks for the second step on every sign-in of their own. */
export async function readAccountAlwaysAsk(userId: string): Promise<boolean> {
    const row = await prisma.userSecurity.findUnique({
        where: { userId },
        select: { alwaysAskSecondStep: true }
    });
    return row?.alwaysAskSecondStep === true;
}

/**
 * Whether no remembered device may skip this account's second step: the
 * instance's switch or its own, either one is enough.
 */
export async function alwaysAskSecondStepFor(userId: string): Promise<boolean> {
    const [instance, account] = await Promise.all([
        readInstanceAlwaysAsk(),
        readAccountAlwaysAsk(userId)
    ]);
    return instance || account;
}

/**
 * Turn the account's own "always ask" on or off. Turning it on ends the passes
 * the account already holds, so none is left listed as remembered.
 */
export async function setAccountAlwaysAsk(userId: string, on: boolean): Promise<void> {
    await prisma.userSecurity.upsert({
        where: { userId },
        create: { userId, alwaysAskSecondStep: on },
        update: { alwaysAskSecondStep: on }
    });
    // Nothing is remembered from here on, so none of the account's passes stays listed as remembered.
    if (on) await revokeTrustedDevices(userId);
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
 * sign-in it was about to skip the second step on asks for it instead. While the
 * account always asks for the second step, every pass is one of those.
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
        const [profile, alwaysAsk] = await Promise.all([
            securityProfileFor(userId),
            alwaysAskSecondStepFor(userId)
        ]);
        if (!profile && !alwaysAsk) return false;
        const device = await prisma.trustedDevice.findUnique({
            where: { identifier },
            select: { userId: true, createdAt: true }
        });
        const answeredAt = device && device.userId === userId ? device.createdAt : pass.createdAt;
        if (!trustedPassOutlived(profile, answeredAt, Date.now(), alwaysAsk)) return false;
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

/**
 * Whether the account waiting on this two-factor challenge may not be remembered:
 * it always asks for the second step, so a "remember this device" ticked on the
 * challenge must not mint a pass. `challenge` is the identifier better-auth's
 * challenge cookie holds; its verification row names the account.
 *
 * Errs toward refusing: a pass not minted costs one more code at the next sign-in,
 * a pass minted against the setting would skip a step the owner asked for.
 */
export async function refusesRememberedDevice(challenge: string): Promise<boolean> {
    try {
        const row = await prisma.verification.findFirst({
            where: { identifier: challenge, expiresAt: { gt: new Date() } },
            select: { value: true }
        });
        if (!row) return false;
        return await alwaysAskSecondStepFor(row.value);
    } catch (error) {
        console.error("remembered device not checked against always-ask:", error);
        return true;
    }
}
