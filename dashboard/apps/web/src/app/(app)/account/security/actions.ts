"use server";

/**
 * Account-security actions. Every one re-resolves the session, so a user can only
 * ever change their own protection, and every input is re-validated against the
 * shared schemas - the dialogs validate the same shapes, but the client is not
 * the enforcement point.
 *
 * Actions that weaken a control (setting a PIN, replacing the recovery questions,
 * changing the password) re-verify the current password inside @polaris/auth, so
 * a stolen session cannot quietly install its own way back in.
 *
 * Every one of them also passes the new-device gate first, when the account has
 * asked for one. The password is not proof of much in the hours after it has been
 * taken, which is exactly when these actions are worth the most to somebody who
 * should not have it.
 */

import { z } from "zod";
import { auth } from "@/lib/auth";
import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/session";
import { clientIp } from "@/lib/request-context";
import { recordAudit } from "@/lib/audit-service";
import { rateLimit } from "@/lib/rate-limit-service";
import { newDeviceRefusal } from "@/lib/device-grace";
import { opaqueFinish, passwordOrProof } from "@/lib/chat/e2ee/schemas";
import {
    provesPassword,
    setPasswordOverOpaque,
    withPasswordOrProof
} from "@/lib/chat/e2ee/opaque-password";
import { setConnectionSignIn } from "@/lib/connections/store";
import { stepUpGranted } from "@/lib/step-up-grant";
import { proveStepUp, sendStepUpCode } from "@/lib/step-up";
import { getTranslations } from "@/lib/i18n/request";
import { firstIssue, localized } from "./action-messages";
import { revokeOtherSessions, sessionSignInRecord } from "@/lib/session-directory";
import {
    newDeviceGraceSchema,
    setPinSchema,
    recoverPasswordSchema,
    securityQuestionsSchema,
    sessionBindingSchema,
    sessionLimitsSchema,
    TWO_FACTOR_DELIVERY_METHODS,
    type TwoFactorDeliveryMethod
} from "@polaris/core";
import {
    beginSessionRotation,
    carrySignInRecord,
    changeUserPassword,
    setNewDeviceGrace,
    setConnectionSignInChallenge,
    setEmailLinkSignIn,
    setUsernameSignIn,
    setAutoPasskey,
    clearQuickPin,
    clearSecurityQuestions,
    getUserSecurity,
    repairCredentialAccounts,
    resetUserPassword,
    setLoginApprovalRequired,
    setQuickPin,
    setSecurityQuestions,
    updateSessionBinding,
    updateSessionLimits,
    verifyAccountPassword,
    verifySecurityAnswers,
    verifyTotpForSession,
    twoFactorEnabled
} from "@polaris/auth";

type ActionResult = { error?: string };

/**
 * What a screen is told when its two minutes have run out.
 *
 * A sentence rather than a code, because it is shown: the dialog reopens on it
 * and the person types one proof rather than reading about an error.
 */
async function needsProof(): Promise<ActionResult> {
    return { error: (await getTranslations("accountSecurity"))("errors.needsProof") };
}

async function refuse(
    key: "errors.noLongerConnected" | "errors.pickOfferedWait"
): Promise<ActionResult> {
    return { error: (await getTranslations("accountSecurity"))(key) };
}

/**
 * Allow, or stop allowing, one connected account as a way into this Polaris.
 *
 * A way in, so it is gated like the rest of this page: a browser the account has
 * only just met waits it out first. Turning it off never unlinks anything - what
 * the account was connected for goes on working - and turning it on is worth
 * nothing on its own unless the operator allows that service too.
 */
export async function setConnectionSignInAction(
    connectionId: string,
    enabled: boolean
): Promise<ActionResult> {
    const user = await requireUser();
    const blocked = await newDeviceRefusal(user);
    if (blocked) return localized({ error: blocked });
    // Proved once for this screen and good for two minutes, so a person changing
    // three of these answers one challenge. See `step-up-grant` for why that is
    // the stronger gate rather than the softer one.
    if (!(await stepUpGranted(user.id, user.sessionId, "connected-sign-in"))) {
        return needsProof();
    }

    const parsed = z.string().uuid().safeParse(connectionId);
    if (!parsed.success) return refuse("errors.noLongerConnected");

    const updated = await setConnectionSignIn(user.id, parsed.data, enabled === true);
    if (!updated) return refuse("errors.noLongerConnected");
    revalidatePath("/account/security", "layout");
    return {};
}

/**
 * Ask for the second-factor challenge after a connected account signs this
 * person in, or stop asking.
 *
 * Gated like the rest of the page, because turning it off takes a step away. The
 * instance's own demand is read separately and is not touched here, so an
 * operator who asks for it everywhere goes on getting it whatever this says.
 */
export async function setConnectionSignInChallengeAction(
    challenge: boolean
): Promise<ActionResult> {
    const user = await requireUser();
    const blocked = await newDeviceRefusal(user);
    if (blocked) return localized({ error: blocked });
    if (!(await stepUpGranted(user.id, user.sessionId, "connected-sign-in"))) {
        return needsProof();
    }

    await setConnectionSignInChallenge(user.id, challenge === true);
    await recordAudit({
        actorId: user.id,
        action: "account.connection-sign-in.challenge",
        metadata: { challenge: challenge === true }
    });
    revalidatePath("/account/security", "layout");
    return {};
}

/**
 * Let a link emailed to this account sign it in, or stop letting it.
 *
 * A way in, so it is gated like the rest of this page: a browser the account has
 * only just met waits it out first, because the hours after a password is taken
 * are exactly when somebody would reach for this.
 *
 * Turning it on adds a way in that the mailbox holds; turning it off takes it
 * away from the next request rather than from a link already sent, which stops
 * working on its own within ten minutes. Both directions are recorded: this is
 * the kind of change an account's owner should be able to find afterwards.
 */
/**
 * Whether this account's username may stand in for its address at sign-in.
 *
 * Behind the new-device gate like every other setting that changes what guards
 * the account: somebody who has just taken a password must not be able to widen
 * or narrow the ways in from a browser the owner has never seen.
 */
export async function setUsernameSignInAction(enabled: boolean): Promise<ActionResult> {
    const user = await requireUser();
    const blocked = await newDeviceRefusal(user);
    if (blocked) return localized({ error: blocked });

    await setUsernameSignIn(user.id, enabled === true);
    await recordAudit({
        actorId: user.id,
        action: "account.username-sign-in",
        metadata: { enabled: enabled === true }
    });
    revalidatePath("/account/security", "layout");
    return {};
}

/**
 * Ask for the passkey on its own when a sign-in or vault unlock screen opens.
 *
 * Not held back on a new device, unlike the switches around it: it changes how
 * many presses a sign-in takes, not what it takes, so there is nothing here for
 * somebody on a browser the owner has never seen to gain.
 */
export async function setAutoPasskeyAction(enabled: boolean): Promise<ActionResult> {
    const user = await requireUser();
    await setAutoPasskey(user.id, enabled === true);
    await recordAudit({
        actorId: user.id,
        action: "account.auto-passkey",
        metadata: { enabled: enabled === true }
    });
    revalidatePath("/account/security", "layout");
    return {};
}

export async function setEmailLinkSignInAction(enabled: boolean): Promise<ActionResult> {
    const user = await requireUser();
    const blocked = await newDeviceRefusal(user);
    if (blocked) return localized({ error: blocked });

    await setEmailLinkSignIn(user.id, enabled === true);
    await recordAudit({
        actorId: user.id,
        action: "account.email-link-sign-in",
        metadata: { enabled: enabled === true }
    });
    revalidatePath("/account/security", "layout");
    return {};
}

/** Guess-throttling for the identity proofs that stand in for the password. */
const RECOVERY_LIMIT = 5;
const RECOVERY_WINDOW_MS = 15 * 60 * 1000;

export async function changePasswordAction(
    currentPassword: string,
    newPassword: string
): Promise<ActionResult> {
    const user = await requireUser();
    const blocked = await newDeviceRefusal(user);
    if (blocked) return localized({ error: blocked });
    const result = await changeUserPassword(
        auth,
        user.id,
        String(currentPassword),
        String(newPassword)
    );
    if (!result.error) {
        await revokeOtherSessions(user.id, user.sessionId);
        await recordAudit({ actorId: user.id, action: "account.password.changed" });
    }
    return localized(result);
}

/**
 * `changePasswordAction` without either password: the current one proven and the
 * new one registered over OPAQUE in the browser (docs/chat-e2ee-phase1.md,
 * "Password flows over OPAQUE"). The same gates, the same session sweep and the
 * same audit entry; the proof is spent whether it holds or not, and the
 * attempts count against the same per-account limit the OPAQUE routes keep.
 */
export async function changePasswordOpaqueAction(input: unknown): Promise<ActionResult> {
    const user = await requireUser();
    const blocked = await newDeviceRefusal(user);
    if (blocked) return localized({ error: blocked });
    // No `set` when the browser already knew the current password was wrong:
    // the proof is still spent here, so the attempt counts.
    const parsed = z.object({ proof: opaqueFinish, set: opaqueFinish.optional() }).safeParse(input);
    const t = await getTranslations("accountSecurity");
    if (!parsed.success) return { error: t("errors.unreadable") };
    if (!(await provesPassword(user.id, parsed.data.proof)))
        return { error: t("known.wrongPassword") };
    if (!parsed.data.set || !(await setPasswordOverOpaque(user.id, parsed.data.set)))
        return { error: t("password.notChanged") };
    await repairCredentialAccounts(user.id);
    await revokeOtherSessions(user.id, user.sessionId);
    await recordAudit({
        actorId: user.id,
        action: "account.password.changed",
        metadata: { method: "opaque" }
    });
    return {};
}

/** What the code sent beside the recovery answers is minted against. */
const RECOVERY_CODE_PURPOSE = "password-recovery";

/**
 * Send the code the recovery answers have to be accompanied by, to any email or
 * phone the account can receive one on - set up as a second factor or not, since
 * an account without one is exactly the one that needs this.
 */
export async function sendRecoveryCodeAction(method: unknown): Promise<ActionResult> {
    const user = await requireUser();
    const parsed = z.enum(TWO_FACTOR_DELIVERY_METHODS).safeParse(method);
    if (!parsed.success)
        return { error: (await getTranslations("accountSecurity"))("errors.codeNotSent") };
    return localized(
        await sendStepUpCode(user.id, RECOVERY_CODE_PURPOSE, parsed.data, { anyReachable: true })
    );
}

/** The answers and the sent code, both checked whatever the other says, so the
 *  reply does not tell which of them was wrong. */
async function answersWithCode(
    userId: string,
    answers: readonly string[],
    code: { method: TwoFactorDeliveryMethod; code: string }
): Promise<boolean> {
    const [answered, sent] = await Promise.all([
        verifySecurityAnswers(auth, userId, answers),
        proveStepUp(
            userId,
            RECOVERY_CODE_PURPOSE,
            { proof: code.method, code: code.code },
            { anyReachable: true }
        )
    ]);
    return answered && !sent.error;
}

/**
 * Set a new password without the old one, for a user who has forgotten it while
 * still signed in. Identity is proven by a valid authenticator code, or by the
 * recovery questions together with a code sent to the account's email or phone.
 * The answers never pass on their own: they only add weight to a code. Both are
 * throttled, because both are guessable in a way a password is not. Succeeding
 * also ends every other session.
 */
export async function recoverPasswordAction(input: unknown): Promise<ActionResult> {
    const user = await requireUser();
    const blocked = await newDeviceRefusal(user);
    if (blocked) return localized({ error: blocked });
    const parsed = recoverPasswordSchema.safeParse(input);
    if (!parsed.success) return firstIssue(parsed.error.issues, "errors.checkForm");

    const throttle = await rateLimit(
        `account-recovery:${user.id}`,
        RECOVERY_LIMIT,
        RECOVERY_WINDOW_MS
    );
    if (!throttle.ok) {
        const t = await getTranslations("accountSecurity");
        return {
            error: t("errors.tooManyAttempts", {
                minutes: Math.ceil(throttle.retryAfterMs / 60000)
            })
        };
    }

    const { totpCode, code, answers } = parsed.data;
    let used = false;
    const proven = totpCode
        ? (await twoFactorEnabled(user.id)) &&
          (await verifyTotpForSession(auth, await headers(), totpCode, (reason) => {
              used = reason === "used";
          }))
        : code !== undefined && (await answersWithCode(user.id, answers, code));
    if (!proven) {
        await recordAudit({ actorId: user.id, action: "account.password.recovery-failed" });
        const t = await getTranslations("accountSecurity");
        return { error: t(used ? "known.codeUsed" : "errors.notVerified") };
    }

    const result = await resetUserPassword(auth, user.id, parsed.data.newPassword);
    if (!result.error) {
        await revokeOtherSessions(user.id, user.sessionId);
        await recordAudit({ actorId: user.id, action: "account.password.recovered" });
    }
    return localized(result);
}

/**
 * Announce that this session is about to be replaced, so its replacement is not
 * mistaken for a new sign-in and held for approval.
 *
 * Arming or removing an authenticator ends the session it was done from and
 * issues a fresh one; without this the user was sent to the approval screen and
 * told to allow it from another session, which is exactly the session that had
 * just been ended. Called by the authenticator dialogs immediately before the
 * step that replaces the session.
 *
 * The replacement inherits how this session signed in, for the same reason: it is
 * the same sign-in continuing, and a session list that suddenly could not say how
 * the reader's own device got in would be reporting the rotation as a mystery.
 */
export async function beginSessionRotationAction(): Promise<void> {
    const user = await requireUser();
    const ip = (await clientIp()) ?? null;
    await beginSessionRotation(user.id, ip);
    await carrySignInRecord(user.id, await sessionSignInRecord(user.id, user.sessionId), ip);
}

/** What a check refused over a proof reads as: the sentence a wrong typed
 *  password gets, so the two are indistinguishable. */
async function wrongPassword(): Promise<ActionResult> {
    return { error: (await getTranslations("accountSecurity"))("known.wrongPassword") };
}

/** Stands in for the password in `setPinSchema` once `passwordOrProof` has read
 *  it, so the PIN rules stay the shared schema's whatever shape it came in. */
const READ_ABOVE = "-";

export async function setPinAction(input: unknown): Promise<ActionResult> {
    const user = await requireUser();
    const blocked = await newDeviceRefusal(user);
    if (blocked) return localized({ error: blocked });
    const given = z.object({ password: passwordOrProof }).safeParse(input);
    if (!given.success) return firstIssue(given.error.issues, "errors.checkForm");
    const parsed = setPinSchema.safeParse({ ...(input as object), password: READ_ABOVE });
    if (!parsed.success) return firstIssue(parsed.error.issues, "errors.checkForm");
    const { pin } = parsed.data;
    const result =
        (await withPasswordOrProof(user.id, given.data.password, (password) =>
            setQuickPin(auth, user.id, pin, password)
        )) ?? (await wrongPassword());
    if (!result.error) {
        await recordAudit({ actorId: user.id, action: "account.pin.set" });
        revalidatePath("/account/security", "layout");
    }
    return localized(result);
}

export async function clearPinAction(password: unknown): Promise<ActionResult> {
    const user = await requireUser();
    const blocked = await newDeviceRefusal(user);
    if (blocked) return localized({ error: blocked });
    // Approving a sign-in is what the PIN proves, so it cannot outlive the PIN.
    const security = await getUserSecurity(user.id);
    if (security.requireLoginApproval) {
        return { error: (await getTranslations("accountSecurity"))("errors.approvalNeedsPin") };
    }
    const result =
        (await withPasswordOrProof(user.id, password, (typed) =>
            clearQuickPin(auth, user.id, typed)
        )) ?? (await wrongPassword());
    if (!result.error) {
        await recordAudit({ actorId: user.id, action: "account.pin.cleared" });
        revalidatePath("/account/security", "layout");
    }
    return localized(result);
}

/**
 * Set how long a device newly seen on this account waits before it may change
 * anything here.
 *
 * Gated like everything else on the page, which is what stops the wait being the
 * first thing a device inside one turns off. Raising it, lowering it and turning
 * it off are all the same decision and all need a device the account already
 * knows.
 */
export async function setNewDeviceGraceAction(days: unknown): Promise<ActionResult> {
    const user = await requireUser();
    const blocked = await newDeviceRefusal(user);
    if (blocked) return localized({ error: blocked });
    const parsed = newDeviceGraceSchema.safeParse(days);
    if (!parsed.success) return refuse("errors.pickOfferedWait");
    await setNewDeviceGrace(user.id, parsed.data);
    await recordAudit({
        actorId: user.id,
        action: "account.new-device-grace.updated",
        metadata: { days: parsed.data }
    });
    revalidatePath("/account/security", "layout");
    return {};
}

/**
 * Store what this account ties its sessions to.
 *
 * No password asked for, unlike the settings that take a protection away: both of
 * these only ever narrow where a session works. Turning the client binding off
 * does widen it, and is the one case worth a thought - but a session that has
 * been stolen is already refused by the binding it would have to turn off, so
 * asking would only be asking the real owner.
 */
export async function updateSessionBindingAction(input: unknown): Promise<ActionResult> {
    const user = await requireUser();
    const blocked = await newDeviceRefusal(user);
    if (blocked) return localized({ error: blocked });
    const parsed = sessionBindingSchema.safeParse(input);
    if (!parsed.success) return firstIssue(parsed.error.issues, "errors.checkForm");
    await updateSessionBinding(user.id, parsed.data);
    await recordAudit({
        actorId: user.id,
        action: "account.session-binding.updated",
        metadata: parsed.data
    });
    revalidatePath("/account/security", "layout");
    return {};
}

export async function updateSessionLimitsAction(input: unknown): Promise<ActionResult> {
    const user = await requireUser();
    const blocked = await newDeviceRefusal(user);
    if (blocked) return localized({ error: blocked });
    const parsed = sessionLimitsSchema.safeParse(input);
    if (!parsed.success) return firstIssue(parsed.error.issues, "errors.checkForm");
    await updateSessionLimits(user.id, parsed.data);
    await recordAudit({
        actorId: user.id,
        action: "account.session-limits.updated",
        metadata: parsed.data
    });
    revalidatePath("/account/security", "layout");
    return {};
}

/**
 * Turn the sign-in approval gate on or off. Allowing a waiting sign-in asks for
 * the quick-unlock PIN, so the gate cannot be armed without one: otherwise the
 * approval would rest on nothing more than the open session it is decided from.
 *
 * It is also the alternative to a second factor rather than an addition to it: an
 * account that answers a code at sign-in is not held for approval as well, so
 * arming the gate while the authenticator is on is refused instead of quietly
 * storing a setting that would never be used.
 *
 * Taking the gate down widens the ways in, so it is verified the same way the
 * other second-factor settings are - a stolen session cannot quietly disarm it.
 */
export async function setLoginApprovalAction(
    required: boolean,
    password: unknown
): Promise<ActionResult> {
    const user = await requireUser();
    const blocked = await newDeviceRefusal(user);
    if (blocked) return localized({ error: blocked });
    if (
        !(await withPasswordOrProof(user.id, password, (typed) =>
            verifyAccountPassword(auth, user.id, typed)
        ))
    ) {
        return { error: (await getTranslations("accountSecurity"))("known.wrongPassword") };
    }
    if (required === true && (await twoFactorEnabled(user.id))) {
        return { error: (await getTranslations("accountSecurity"))("errors.authenticatorFirst") };
    }
    if (required === true && !(await getUserSecurity(user.id)).hasPin) {
        return { error: (await getTranslations("accountSecurity"))("errors.pinFirst") };
    }
    await setLoginApprovalRequired(user.id, required === true);
    await recordAudit({
        actorId: user.id,
        action: required ? "account.login-approval.enabled" : "account.login-approval.disabled"
    });
    revalidatePath("/account/security", "layout");
    return {};
}

export async function setSecurityQuestionsAction(
    password: unknown,
    input: unknown
): Promise<ActionResult> {
    const user = await requireUser();
    const blocked = await newDeviceRefusal(user);
    if (blocked) return localized({ error: blocked });
    const parsed = securityQuestionsSchema.safeParse(input);
    if (!parsed.success) return firstIssue(parsed.error.issues, "errors.checkForm");
    const { answers } = parsed.data;
    const result =
        (await withPasswordOrProof(user.id, password, (typed) =>
            setSecurityQuestions(auth, user.id, typed, answers)
        )) ?? (await wrongPassword());
    if (!result.error) {
        await recordAudit({ actorId: user.id, action: "account.security-questions.set" });
        revalidatePath("/account/security", "layout");
    }
    return localized(result);
}

export async function clearSecurityQuestionsAction(password: unknown): Promise<ActionResult> {
    const user = await requireUser();
    const blocked = await newDeviceRefusal(user);
    if (blocked) return localized({ error: blocked });
    const result =
        (await withPasswordOrProof(user.id, password, (typed) =>
            clearSecurityQuestions(auth, user.id, typed)
        )) ?? (await wrongPassword());
    if (!result.error) {
        await recordAudit({ actorId: user.id, action: "account.security-questions.cleared" });
        revalidatePath("/account/security", "layout");
    }
    return localized(result);
}
