/**
 * How each change that can wait for a second administrator is read, checked and
 * made. The action that asked and the approval that runs it later go through the
 * same functions here, so an approved change is the one that was asked for.
 *
 * `state` is what the change starts from. It is kept with the request and
 * compared again at approval: settings somebody saved in between would otherwise
 * be overwritten by a form filled in before them.
 *
 * Server-only.
 */

import { z } from "zod";
import { prisma } from "@polaris/db";
import * as core from "@polaris/core";
import { getSetting } from "@/lib/setting-store";
import { recordAudit } from "@/lib/audit-service";
import * as profile from "@/lib/security-profile";
import { readSecondPerson, writeSecondPerson } from "./settings";
import { getAutoUpdatePolicy, saveAutoUpdatePolicy } from "@/lib/update-watcher";
import { getInstanceSecurity, setInstanceSecurity } from "@/lib/instance-security";
import { secondPersonSchema, type HeldKind, type SecondPersonSettings } from "./kinds";
import { getSecurityUpdatePolicy, saveSecurityUpdatePolicy } from "@/lib/update-changelog";

type Outcome = Promise<{ error?: string }>;

interface Change<T> {
    input: z.ZodType<T, z.ZodTypeDef, unknown>;
    /** What the change starts from, or null when what it is about is gone. */
    state: (input: T) => Promise<Record<string, unknown> | null>;
    run: (actorId: string, input: T) => Outcome;
    /** The account it is about. */
    userOf?: (input: T) => string;
    /** The values it leaves, for the before and after shown to the approver. */
    after?: (input: T) => Record<string, unknown>;
}

const define = <T>(change: Change<T>): Change<T> => change;

export const signInInput = core.instanceSecuritySchema.omit({ secondFactorRiskAccepted: true });
export type SignInInput = z.infer<typeof signInInput>;

const profileInput = z.object({
    level: core.securityProfileChoiceSchema.shape.level,
    alwaysAsk: z.boolean()
});
export type ProfileInput = z.infer<typeof profileInput>;

const timing = z.enum(core.SECURITY_UPDATE_TIMINGS);
export const fixesInput = z.object({
    critical: timing,
    high: timing,
    medium: timing,
    low: timing,
    /** The time each severity set to "every day at" installs at. */
    times: core.securityUpdateTimesSchema.default({})
});
export type FixesInput = z.infer<typeof fixesInput>;

/** Save the sign-in rules, recording who accepted the risk of lowering them. */
export async function applySignIn(actorId: string, chosen: SignInInput): Outcome {
    const previous = await getInstanceSecurity();
    const turningOff = previous.requireSecondFactor && !chosen.requireSecondFactor;
    const lowering = core.instanceSecurityLowers(previous, chosen);
    const secondFactorRiskAccepted = chosen.requireSecondFactor
        ? null
        : turningOff
          ? { by: actorId, at: new Date().toISOString() }
          : previous.secondFactorRiskAccepted;
    await setInstanceSecurity({ ...chosen, secondFactorRiskAccepted });
    await recordAudit({
        actorId,
        action: "instance.security.updated",
        metadata: {
            requireSecondFactor: chosen.requireSecondFactor,
            acceptedFactors: chosen.acceptedFactors,
            challengeConnectionSignIn: chosen.challengeConnectionSignIn,
            requireLoginApproval: chosen.requireLoginApproval,
            requirePhishingResistant: chosen.requirePhishingResistant,
            requirePhone: chosen.requirePhone,
            // Who accepted it is the actor; when is this entry's own time.
            ...(turningOff ? { secondFactorRiskAccepted: true } : {}),
            ...(lowering ? { lowered: true, riskAccepted: true } : {})
        }
    });
    return {};
}

async function profileNow(): Promise<ProfileInput> {
    const [stored, alwaysAsk] = await Promise.all([
        profile.getInstanceSecurityProfile(),
        profile.getInstanceAlwaysAsk()
    ]);
    return { level: stored?.level ?? "off", alwaysAsk };
}

/** Whether going from one profile to another weakens what everyone is held to. Pure. */
export const profileLowers = (from: ProfileInput, to: ProfileInput): boolean =>
    core.securityProfileRank(to.level) < core.securityProfileRank(from.level) ||
    (from.alwaysAsk && !to.alwaysAsk);

export async function applyProfile(actorId: string, chosen: ProfileInput): Outcome {
    const previous = await profileNow();
    const { level, alwaysAsk } = chosen;
    if (level !== previous.level)
        await profile.setInstanceSecurityProfile(level === "off" ? null : level);
    if (alwaysAsk !== previous.alwaysAsk) await profile.setInstanceAlwaysAsk(alwaysAsk);
    await recordAudit({
        actorId,
        action: "instance.security.profile",
        metadata: {
            from: previous.level,
            to: level,
            ...(alwaysAsk !== previous.alwaysAsk ? { alwaysAskSecondStep: alwaysAsk } : {}),
            ...(profileLowers(previous, chosen) ? { lowered: true, riskAccepted: true } : {})
        }
    });
    return {};
}

export async function sessionLimitsNow(): Promise<core.SessionLimitLayer> {
    return core.parseSessionLimitLayer(await getSetting(core.SESSION_LIMITS_SETTING_KEY));
}

export async function applySessionLimits(actorId: string, next: core.SessionLimitLayer): Outcome {
    const previous = await sessionLimitsNow();
    const { setInstanceSessionLimits } = await import("@/lib/session-limits");
    await setInstanceSessionLimits(next);
    await recordAudit({
        actorId,
        action: "instance.security.session-limits",
        metadata: {
            before: previous,
            after: next,
            ...(core.lowersSessionLimits(previous, next) ? { lowered: true } : {})
        }
    });
    return {};
}

export async function applyAutoUpdate(actorId: string, policy: core.AutoUpdatePolicy): Outcome {
    const previous = await getAutoUpdatePolicy();
    await saveAutoUpdatePolicy(policy);
    if (previous.mode !== policy.mode) {
        await recordAudit({
            actorId,
            action: "system.auto-updates",
            metadata: {
                from: previous.mode,
                to: policy.mode,
                ...(policy.mode === "off" ? { riskAccepted: true } : {})
            }
        });
    }
    return {};
}

export async function applyFixes(
    actorId: string,
    timings: FixesInput
): Promise<{ policy: core.SecurityUpdatePolicy }> {
    const previous = await getSecurityUpdatePolicy();
    const risky = core.securityPolicyTakesRisk(timings);
    // Only a change that leaves a critical or high fix waiting longer than it
    // did takes the acceptance again; saving medium or low beside a risk
    // already accepted keeps that acceptance as it was.
    const lowered = core.securityPolicyLowers(previous, timings);
    const policy: core.SecurityUpdatePolicy = {
        ...timings,
        // A time picked for a severity is kept when it is switched away from
        // "every day at", so switching back does not lose it.
        times: { ...previous.times, ...timings.times },
        riskAccepted: !risky
            ? null
            : lowered || !previous.riskAccepted
              ? { by: actorId, at: new Date().toISOString() }
              : previous.riskAccepted
    };
    await saveSecurityUpdatePolicy(policy);
    await recordAudit({
        actorId,
        action: "system.security-updates",
        metadata: { ...timings, riskAccepted: risky }
    });
    return { policy };
}

export async function applySecondPerson(actorId: string, next: SecondPersonSettings): Outcome {
    const previous = await readSecondPerson();
    await writeSecondPerson(next);
    await recordAudit({
        actorId,
        action: "instance.security.second-person",
        metadata: { from: previous, to: next }
    });
    return {};
}

const aboutUser = z.object({ userId: z.string().uuid() });
type AboutUser = z.infer<typeof aboutUser>;

/** An account as it stood: a promotion already made, or an account whose address
 *  moved to somebody else since, is not the change that was asked for. */
const userState = ({ userId }: AboutUser) =>
    prisma.user.findUnique({ where: { id: userId }, select: { isAdmin: true, email: true } });

/** Their screens were drawn for the access they had. See `access-live`. */
async function setAdmin(actorId: string, userId: string, isAdmin: boolean): Outcome {
    const [{ setAdminAccess }, { publishAccessChange }] = await Promise.all([
        import("@/lib/user-admin-service"),
        import("@/lib/access-live")
    ]);
    const result = await setAdminAccess(actorId, userId, isAdmin);
    if (!result.error) publishAccessChange({ userIds: [userId] });
    return result;
}

const CHANGES = {
    "security.sign-in": define({
        input: signInInput,
        state: async () => {
            const { secondFactorRiskAccepted: _, ...policy } = await getInstanceSecurity();
            return policy;
        },
        run: applySignIn,
        after: (input) => input
    }),
    "security.profile": define({
        input: profileInput,
        state: async () => ({ ...(await profileNow()) }),
        run: applyProfile,
        after: (input) => input
    }),
    "security.sessions": define({
        input: core.sessionLimitLayerInputSchema,
        state: async () => ({ ...(await sessionLimitsNow()) }),
        run: applySessionLimits,
        after: (input) => input
    }),
    "security.auto-update": define({
        input: core.autoUpdatePolicySchema,
        state: async () => ({ ...(await getAutoUpdatePolicy()) }),
        run: applyAutoUpdate,
        after: (input) => input
    }),
    "security.fixes": define({
        input: fixesInput,
        state: async () => {
            const { riskAccepted: _, ...policy } = await getSecurityUpdatePolicy();
            return policy;
        },
        run: async (actorId, input) => {
            await applyFixes(actorId, input);
            return {};
        },
        after: (input) => input
    }),
    "security.second-person": define({
        input: secondPersonSchema,
        state: async () => ({ ...(await readSecondPerson()) }),
        run: applySecondPerson,
        after: (input) => input
    }),
    "user.promote": define({
        input: aboutUser,
        state: userState,
        run: (actorId, { userId }) => setAdmin(actorId, userId, true),
        userOf: ({ userId }) => userId
    }),
    "user.demote": define({
        input: aboutUser,
        state: userState,
        run: (actorId, { userId }) => setAdmin(actorId, userId, false),
        userOf: ({ userId }) => userId
    }),
    "user.delete": define({
        input: aboutUser,
        state: userState,
        run: async (actorId, { userId }) =>
            (await import("@/lib/user-admin-service")).deleteUser(actorId, userId),
        userOf: ({ userId }) => userId
    })
} satisfies Record<HeldKind, unknown>;

/** A change of a kind known only at run time. Its input is read with its own
 *  schema before anything else touches it. */
export function changeOf(kind: HeldKind): Change<unknown> {
    return CHANGES[kind] as unknown as Change<unknown>;
}
