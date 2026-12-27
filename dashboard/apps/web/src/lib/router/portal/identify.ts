/**
 * Proving who somebody is for a guest network, with the account's own factors and
 * without opening a session: no cookie, no session row, nothing that opens
 * Polaris. What comes out is an account id for one grant.
 *
 * Passkeys are never asked here: a phone's captive sheet cannot run them.
 *
 * Server-only.
 */

import { auth } from "@/lib/auth";
import { prisma } from "@polaris/db";
import { passwordSignInRefused } from "@polaris/core";
import { canApproveFromBrowser } from "@/lib/device-approval";
import { phoneCanApprove } from "@/lib/mobile/sign-in-approval";
import { getInstanceSecurity, phishingResistantRequiredFor } from "@/lib/instance-security";
import {
    emailForPhone,
    emailForUsername,
    hashSecret,
    samlDomainPolicies,
    spendRecoveryCodeForUser,
    verifyAccountPassword,
    verifyTotpForUser
} from "@polaris/auth";

export interface SecondStep {
    /** An authenticator or backup code is accepted. */
    readonly code: boolean;
    /** A signed-in device can be asked. */
    readonly approval: boolean;
}

export type Identified =
    | { ok: false }
    | { ok: true; userId: string; second: null }
    | { ok: true; userId: string; second: SecondStep };

async function emailFor(identifier: string): Promise<string | null> {
    const value = identifier.trim().toLowerCase();
    if (value.includes("@")) return value;
    if (value.startsWith("+")) return emailForPhone(value, value.replace(/[^+\d]/g, ""));
    return emailForUsername(value);
}

/**
 * Whether the password names an account that may join with it. Every refusal
 * reads the same, and an unknown account costs a hash like a known one.
 */
export async function identifyByPassword(identifier: string, password: string): Promise<Identified> {
    const email = await emailFor(identifier);
    const user = email
        ? await prisma.user.findUnique({
              where: { email },
              select: {
                  id: true,
                  email: true,
                  isAdmin: true,
                  bannedAt: true,
                  twoFactorEnabled: true,
                  passwordChangeRequired: true
              }
          })
        : null;
    if (!user) {
        await hashSecret(auth, password);
        return { ok: false };
    }
    if (!(await verifyAccountPassword(auth, user.id, password))) return { ok: false };
    if (user.bannedAt !== null || user.passwordChangeRequired) return { ok: false };
    if (passwordSignInRefused(user, await samlDomainPolicies())) return { ok: false };
    const settings = await prisma.userSecurity.findUnique({
        where: { userId: user.id },
        select: { lockdownAt: true, requireLoginApproval: true }
    });
    if (settings?.lockdownAt) return { ok: false };

    const instance = await getInstanceSecurity();
    const needsKey = await phishingResistantRequiredFor(user.id);
    const armed = user.twoFactorEnabled === true;
    // A key cannot answer on this page, and a code is not one: only a device
    // signed in with a key stands in for it. An account that approves its own
    // sign-ins, or one that owes a second factor it has not set up, is asked there
    // too.
    const onlyApproval =
        needsKey ||
        settings?.requireLoginApproval === true ||
        instance.requireLoginApproval === true ||
        (instance.requireSecondFactor === true && !armed);
    if (!armed && !onlyApproval) return { ok: true, userId: user.id, second: null };
    const approval =
        (await canApproveFromBrowser(user.id, { needsKey })) ||
        (!needsKey && (await phoneCanApprove(user.id)));
    return { ok: true, userId: user.id, second: { code: !onlyApproval, approval } };
}

/** An authenticator code, or one of the backup codes (spent). */
export async function secondFactorMatches(userId: string, typed: string): Promise<boolean> {
    return (await verifyTotpForUser(userId, typed)) || (await spendRecoveryCodeForUser(userId, typed));
}

/** Whether the account only opens with a key, which decides who may approve. */
export const needsKeyToApprove = (userId: string) => phishingResistantRequiredFor(userId);
