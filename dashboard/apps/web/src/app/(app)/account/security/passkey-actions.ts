"use server";

/**
 * Checking a new name against and removing the passkeys on the signed-in
 * account, and the password confirmation that has to come before a new one is registered.
 *
 * Registering one is not here on purpose: the credential is created by the
 * browser through the passkey client, and routing it through a server action
 * would mean handling WebAuthn material Polaris has no reason to touch. What is
 * here is the step before it - proving the password - because the ceremony
 * itself only ever proves the device, and an open session on a borrowed screen
 * was otherwise enough to attach a permanent way in.
 */

import { stepUpRefusal } from "@/lib/step-up-gate";
import { auth } from "@/lib/auth";
import { prisma } from "@polaris/db";
import { requireUser } from "@/lib/session";
import { recordAudit } from "@/lib/audit-service";
import { newDeviceRefusal } from "@/lib/device-grace";
import { getTranslations } from "@/lib/i18n/request";
import { localized } from "./action-messages";
import { z } from "zod";
import {
    ADVANCED_PROTECTION_MIN_PASSKEYS,
    confirmAccountPassword,
    removePasskeyAboveFloor,
    setPasskeyDisabled,
    type PasskeyRequestOptions
} from "@polaris/auth";
import { withPasswordOrProof } from "@/lib/chat/e2ee/opaque-password";
import { findPasskeyNamed } from "@/lib/passkey-directory";
import { PASSKEY_NAME_MAX } from "@polaris/core";
import type { ServerListed } from "@/components/already-listed";
import { announceNewPasskey } from "@/lib/passkey-announce";
import { passkeyFloor } from "@/lib/passkey-floor";
import { passkeyStepUpChallenge } from "@/lib/passkey-step-up";
import { anyStepUpProofSchema, proveStepUp } from "@/lib/step-up";

/** A name the passkey dialog may not use, as it is typed. */
const passkeyNameSchema = z.string().max(PASSKEY_NAME_MAX * 4);

/**
 * The signed-in user's passkey a typed name repeats, or null. Resolves the
 * session rather than taking a user id: everything in a "use server" module is
 * a callable endpoint, so an id from the caller would be an invitation to read
 * someone else's. The ceremony checks again (`assertPasskeyNameFree`).
 */
export async function passkeyNameTakenAction(name: unknown): Promise<ServerListed | null> {
    const user = await requireUser();
    const parsed = passkeyNameSchema.safeParse(name);
    if (!parsed.success) return null;
    return findPasskeyNamed(user.id, parsed.data);
}

/**
 * Prove the account password, so the registration ceremony that follows is
 * allowed to start.
 *
 * The proof is kept against the session for a few minutes rather than handed
 * back, so nothing the browser holds can be replayed as one, and a prompt the
 * user dismissed and reopened does not ask again.
 */
export async function confirmPasswordForPasskeyAction(
    password: unknown
): Promise<{ error?: string }> {
    const user = await requireUser();
    const blocked = await newDeviceRefusal(user);
    if (blocked) return localized({ error: blocked });
    const ok = await withPasswordOrProof(user.id, password, (typed) =>
        confirmAccountPassword(auth, user.id, user.sessionId, typed)
    );
    if (!ok) return { error: (await getTranslations("accountSecurity"))("known.wrongPassword") };
    return {};
}

/** Log and announce the passkey just registered, once (see `announceNewPasskey`). */
export async function notePasskeyAddedAction(): Promise<void> {
    const user = await requireUser();
    await announceNewPasskey(user.id);
}

export async function removePasskeyAction(
    passkeyId: unknown
): Promise<{ error?: string; stepUp?: boolean }> {
    const user = await requireUser();
    const blocked = await newDeviceRefusal(user);
    if (blocked) return localized({ error: blocked });
    const unproved = await stepUpRefusal(user, "device-security");
    if (unproved) return unproved;
    if (typeof passkeyId !== "string")
        return { error: (await getTranslations("accountSecurity"))("errors.unknownPasskey") };
    // Scoped to the owner, so an id from somewhere else deletes nothing.
    const passkey = await prisma.passkey.findFirst({
        where: { id: passkeyId, userId: user.id },
        select: { credentialID: true }
    });
    let removed: { count: number };
    // How many must stay: two under advanced protection, which always keeps a
    // spare, one where the instance requires a key, none otherwise.
    const { floor, advanced } = await passkeyFloor(user.id);
    if (passkey && floor > 0) {
        // The instance requires this account to sign in with a passkey or a
        // security key, so its last one cannot go: without it the next sign-in
        // could not meet the requirement. The same serializable removal
        // better-auth's own endpoint is held to, so two removals racing over
        // the last ones cannot both see one left, whichever door each used.
        const outcome = await removePasskeyAboveFloor(user.id, passkeyId, floor);
        const t = await getTranslations("accountSecurity");
        if (outcome === "floor")
            return {
                error: advanced
                    ? t("errors.advancedProtectionKeys", {
                          count: ADVANCED_PROTECTION_MIN_PASSKEYS
                      })
                    : t("errors.lastRequiredPasskey")
            };
        if (outcome === "retry") return { error: t("errors.passkeyRetry") };
        removed = { count: outcome === "removed" ? 1 : 0 };
    } else {
        [removed] = await prisma.$transaction([
            prisma.passkey.deleteMany({ where: { id: passkeyId, userId: user.id } }),
            prisma.vaultPasskey.deleteMany({
                where: passkey
                    ? { userId: user.id, credentialId: passkey.credentialID }
                    : { id: { in: [] } }
            })
        ]);
    }
    if (removed.count === 0)
        return { error: (await getTranslations("accountSecurity"))("errors.passkeyGone") };
    await recordAudit({
        actorId: user.id,
        action: "account.passkey.removed",
        targetType: "passkey"
    });
    return {};
}

/**
 * What a fresh proof for turning one passkey off or on is minted against. Its
 * own purpose per passkey, so a code or an assertion made for one cannot turn
 * another, and nothing a step-up window holds counts: every change asks again.
 */
function togglePurpose(passkeyId: string): string {
    return `passkey-toggle:${passkeyId}`;
}

const passkeyIdField = z.string().uuid();

const toggleInput = z.object({
    passkeyId: passkeyIdField,
    enabled: z.boolean(),
    proof: anyStepUpProofSchema
});

/**
 * A challenge that only the passkey being turned off or on can answer - turned
 * off included, since it still exists and can still show it is in its owner's
 * hand. The preferred proof for `setPasskeyEnabledAction`.
 */
export async function passkeyToggleChallengeAction(
    passkeyId: unknown
): Promise<{ options?: PasskeyRequestOptions; error?: string }> {
    const user = await requireUser();
    const blocked = await newDeviceRefusal(user);
    if (blocked) return localized({ error: blocked });
    const t = await getTranslations("accountSecurity");
    const id = passkeyIdField.safeParse(passkeyId);
    if (!id.success) return { error: t("errors.unknownPasskey") };
    const owned = await prisma.passkey.findFirst({
        where: { id: id.data, userId: user.id },
        select: { id: true }
    });
    if (!owned) return { error: t("errors.passkeyGone") };
    return passkeyStepUpChallenge(user.id, togglePurpose(id.data), { passkeyId: id.data });
}

/**
 * Turn one of the account's passkeys off, or back on, with a fresh second step
 * spent on this change alone: an assertion from that passkey, or any other way
 * the account can confirm (`stepUpOptions`). Turning one off is held to the same
 * floor as removing it.
 */
export async function setPasskeyEnabledAction(input: unknown): Promise<{ error?: string }> {
    const user = await requireUser();
    const blocked = await newDeviceRefusal(user);
    if (blocked) return localized({ error: blocked });
    const t = await getTranslations("accountSecurity");
    const parsed = toggleInput.safeParse(input);
    if (!parsed.success) return { error: t("errors.unreadable") };
    const { passkeyId, enabled, proof } = parsed.data;

    const passkey = await prisma.passkey.findFirst({
        where: { id: passkeyId, userId: user.id },
        select: { disabledAt: true }
    });
    if (!passkey) return { error: t("errors.passkeyGone") };
    // Already the way it was asked to be: nothing to prove, nothing to change.
    if (Boolean(passkey.disabledAt) === !enabled) return {};

    const { floor, advanced } = await passkeyFloor(user.id);
    const floorError = advanced
        ? t("errors.advancedProtectionKeysOn", { count: ADVANCED_PROTECTION_MIN_PASSKEYS })
        : t("errors.lastRequiredPasskeyOn");
    if (!enabled && floor > 0) {
        // Checked before the proof is spent, so a refusal costs no code; the
        // change below checks again in the same step that writes it.
        const on = await prisma.passkey.count({ where: { userId: user.id, disabledAt: null } });
        if (on <= floor) return { error: floorError };
    }

    const proved = await proveStepUp(user.id, togglePurpose(passkeyId), proof);
    if (proved.error) return localized(proved);

    const outcome = await setPasskeyDisabled(user.id, passkeyId, !enabled, floor);
    if (outcome === "floor") return { error: floorError };
    if (outcome === "retry") return { error: t("errors.passkeyRetry") };
    if (outcome === "gone") return { error: t("errors.passkeyGone") };
    if (outcome === "changed") {
        await recordAudit({
            actorId: user.id,
            action: enabled ? "account.passkey.enabled" : "account.passkey.disabled",
            targetType: "passkey",
            targetId: passkeyId,
            metadata: { proof: proof.proof }
        });
    }
    return {};
}
