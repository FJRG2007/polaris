/**
 * The deployment's own demand on every account: carry a second factor, or do not
 * get in.
 *
 * Two questions live here and nothing else does. What the instance asks for, which
 * an administrator sets under Management > Security; and what one account still
 * owes against it, which the session guard asks on every request and the enrollment
 * step asks to know what to offer. Keeping both in one module is what stops the
 * gate and the screen that clears it from disagreeing - a gate that holds somebody
 * for a factor the screen does not offer is a locked instance.
 *
 * Where the factor is asked for is part of the first question, so it is settled
 * here too: a sign-in with a connected account defers to that account's own gates
 * and is not challenged again unless the instance or the person says otherwise.
 *
 * Whether a factor can be armed is a fact about the deployment, not about the
 * policy: the authenticator always can, and the email code only where there is a
 * channel to send from. So the accepted list is filtered by what actually works
 * before anybody is shown it, and an instance whose mail breaks falls back to
 * asking for an authenticator rather than asking for something impossible.
 */

import { cache } from "react";
import { prisma } from "@polaris/db";
import { getAuthMailStatus } from "@/lib/auth-mail";
import { phoneCodeRoute } from "@/lib/messaging/code-senders";
import { getSetting, setSetting } from "@/lib/setting-store";
import { securityProfileOf } from "@/lib/security-profile";
import {
    advancedProtectionEnrolled,
    advancedProtectionOwesKey,
    getUserSecurity,
    sessionMeetsKeyRequirement,
    securityProfileOwesKey,
    securityProfileRequiresKey,
    sessionOpenedWithPasskey,
    twoFactorEnabled
} from "@polaris/auth";
import {
    INSTANCE_SECURITY_DEFAULTS,
    INSTANCE_SECURITY_SETTING_KEY,
    instanceSecuritySchema,
    phishingResistantApplies,
    securityProfileForSession,
    securityProfileRules,
    type InstanceSecurityPolicy,
    type SecondFactorEnrollment
} from "@polaris/core";

const POLICY_KEY = INSTANCE_SECURITY_SETTING_KEY;

/**
 * What this instance asks for. Anything unreadable reads as the defaults rather
 * than as "ask for nothing": a policy row somebody corrupted should not quietly
 * drop the requirement it was written to impose.
 *
 * Memoized per request. The session guard asks on every navigation, and one
 * indexed read repeated eight times across a page's server components is eight
 * reads that answer the same.
 */
export const getInstanceSecurity = cache(async (): Promise<InstanceSecurityPolicy> => {
    const stored = await getSetting(POLICY_KEY);
    if (!stored) return INSTANCE_SECURITY_DEFAULTS;
    try {
        const parsed = instanceSecuritySchema.safeParse(JSON.parse(stored));
        return parsed.success ? parsed.data : INSTANCE_SECURITY_DEFAULTS;
    } catch {
        return INSTANCE_SECURITY_DEFAULTS;
    }
});

/** Replace the policy. Validated by the caller against the same schema. */
export async function setInstanceSecurity(policy: InstanceSecurityPolicy): Promise<void> {
    await setSetting(POLICY_KEY, JSON.stringify(policy));
}

/** One way an account can arm its factor, as the enrollment step offers it. */
export interface EnrollmentOption {
    factor: SecondFactorEnrollment;
    /** Where an emailed code would go. Null for the authenticator. */
    target: string | null;
}

/**
 * The ways this account could arm a factor right now: accepted by the instance,
 * and able to work.
 *
 * The authenticator is always among them, which is what makes this list never
 * empty and the requirement always satisfiable. The email code needs somewhere to
 * send and something to send with; the address is the one the account signs in
 * with, confirmed or not, because confirming it is exactly what answering the code
 * does.
 */
export async function enrollmentOptions(userId: string): Promise<EnrollmentOption[]> {
    const policy = await getInstanceSecurity();
    const options: EnrollmentOption[] = [{ factor: "totp", target: null }];
    if (!policy.acceptedFactors.includes("email")) return options;

    const [user, mail] = await Promise.all([
        prisma.user.findUnique({ where: { id: userId }, select: { email: true } }),
        getAuthMailStatus()
    ]);
    if (user?.email && mail.channelId) options.push({ factor: "email", target: user.email });
    return options;
}

/**
 * Whether this account has to arm a factor before it is let any further.
 *
 * Asked on every request behind the session guard, so it answers on the policy
 * alone for the deployments that ask for nothing - which is one memoized read -
 * and only then looks at the account.
 *
 * A security profile always asks for a factor too, but only of a session opened
 * once the profile was in force (`sessionCreatedAt`): one already open when it was
 * chosen meets it at its next sign-in, never in the middle of being used.
 */
export async function owesSecondFactor(userId: string, sessionCreatedAt?: Date): Promise<boolean> {
    const policy = await getInstanceSecurity();
    const bound =
        sessionCreatedAt === undefined
            ? null
            : securityProfileForSession(await securityProfileOf(userId), sessionCreatedAt);
    const required =
        policy.requireSecondFactor || (bound !== null && securityProfileRules(bound).secondFactor);
    if (!required) return false;
    return !(await twoFactorEnabled(userId));
}

/**
 * Whether this account has to confirm a phone number before it is let any further.
 *
 * Held only when a confirmation code can actually reach it: the instance asks for
 * a phone, the account has no confirmed one, and there is a WhatsApp channel to
 * send the code through - the deployment's sender, or the account's own. An
 * account no code can reach is let through rather than stranded, and an
 * administrator is never held, so whoever can turn the requirement off can always
 * get to the screen that does.
 *
 * `known` carries what the caller has already read about the account, so the
 * session guard does not pay for the same row twice.
 */
export async function owesPhone(
    userId: string,
    known?: { isAdmin: boolean; phoneVerified: boolean }
): Promise<boolean> {
    const { requirePhone } = await getInstanceSecurity();
    if (!requirePhone) return false;
    let account = known;
    if (!account) {
        const row = await prisma.user.findUnique({
            where: { id: userId },
            select: {
                isAdmin: true,
                phones: { where: { verifiedAt: { not: null } }, select: { id: true }, take: 1 }
            }
        });
        account = { isAdmin: row?.isAdmin === true, phoneVerified: (row?.phones.length ?? 0) > 0 };
    }
    if (account.isAdmin || account.phoneVerified) return false;
    return (await phoneCodeRoute(userId)) !== null;
}

/**
 * Whether a sign-in with a connected GitHub or Google account still owes the
 * second-factor challenge.
 *
 * Two opinions, and either one is enough: the instance can demand it of every
 * account, and an account can ask for it when the instance does not. Neither
 * cancels the other - the same rule the rest of this screen runs on, where a
 * person may add protection the deployment did not ask for and cannot drop what
 * it did.
 *
 * Off on both is the default, and it is the interesting case: the provider has
 * just put its own sign-in in front of this one, which for most people is a
 * second factor already. An account with no factor armed is not challenged
 * whatever this returns, so the answer only ever matters for the accounts that
 * have one.
 */
/**
 * Whether this session still owes a passkey or security-key sign-in under the
 * instance's policy: the policy covers the account, and the session was opened
 * some other way - and was not let in by a device that itself signed in with a
 * key (`sessionMeetsKeyRequirement`). A session whose sign-in was never recorded (opened before
 * Polaris noted how, or its note lost) owes it too - an unknown sign-in is not
 * treated as a phishing-resistant one.
 *
 * Costs nothing while the requirement is off, which is every instance until an
 * administrator turns it on.
 */
export async function owesPhishingResistantSignIn(
    userId: string,
    sessionId: string,
    isAdmin?: boolean,
    /**
     * The session's own row, when the caller already holds it (the guard does
     * on every request after the first). Without it the row is read only when
     * an answer depends on it.
     */
    held?: { newDeviceRule?: string | null; signInMethod?: string | null }
): Promise<boolean> {
    // A sign-in from a device the account never used, under a rule that asks
    // for a passkey there (lib/session-limits). The page that clears this asks
    // the same question, so the guard and the page cannot disagree into a loop.
    const fromNewDevice =
        held ??
        (await prisma.sessionState.findUnique({
            where: { sessionId },
            select: { newDeviceRule: true, signInMethod: true }
        }));
    if (
        fromNewDevice?.newDeviceRule === "passkey" &&
        fromNewDevice.signInMethod !== "passkey" &&
        !(await sessionOpenedWithPasskey(sessionId))
    )
        return true;
    // The account's own advanced protection asks the same of new sign-ins,
    // whatever the instance requires.
    if (await advancedProtectionOwesKey(userId, sessionId)) return true;
    // So does a Maximum security profile.
    const profile = await securityProfileOf(userId);
    if (await securityProfileOwesKey(userId, sessionId, profile)) return true;
    const { requirePhishingResistant: scope } = await getInstanceSecurity();
    if (scope === "off") return false;
    const admin =
        isAdmin ??
        (await prisma.user.findUnique({ where: { id: userId }, select: { isAdmin: true } }))
            ?.isAdmin === true;
    if (!phishingResistantApplies(scope, admin)) return false;
    return !(await sessionMeetsKeyRequirement(sessionId));
}

/** Whether the policy asks this account for passkey sign-ins at all. */
export async function phishingResistantRequiredFor(userId: string): Promise<boolean> {
    if (await advancedProtectionEnrolled(userId)) return true;
    if (await securityProfileRequiresKey(userId)) return true;
    const { requirePhishingResistant: scope } = await getInstanceSecurity();
    if (scope === "off") return false;
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { isAdmin: true } });
    return phishingResistantApplies(scope, user?.isAdmin === true);
}

export async function connectionSignInChallenged(userId: string): Promise<boolean> {
    const policy = await getInstanceSecurity();
    if (policy.challengeConnectionSignIn) return true;
    return (await getUserSecurity(userId)).challengeConnectionSignIn;
}
