"use server";

/**
 * Session-management actions. Each re-resolves the session, so the ids a client
 * sends are only ever matched against the caller's own sessions - a forged id
 * belonging to another account simply matches nothing.
 *
 * Everything that reaches another device passes the new-device gate first, when
 * the account has asked for one. Signing the account's other devices out is the
 * move that removes the witnesses, and it is worth the most to somebody who has
 * just arrived with a password they should not have. Reading the lists, and
 * signing out the browser in hand, are never gated: the first changes nothing and
 * the second only ever closes a door on itself.
 */

import { z } from "zod";
import { prisma } from "@polaris/db";
import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/session";
import { recordAudit } from "@/lib/audit-service";
import { rateLimit } from "@/lib/rate-limit-service";
import { newDeviceRefusal } from "@/lib/device-grace";
import { stepUpRefusal } from "@/lib/step-up-gate";
import { getTranslations } from "@/lib/i18n/request";
import { localized } from "../security/action-messages";
import { revokeTrustedDevice, revokeTrustedDevices } from "@polaris/auth";
import { DEVICE_GROUP_KEY_PATTERN } from "@/lib/device-sessions/device-groups";
import {
    blockDevice,
    resolveDeviceGroup,
    signOutDevice,
    unblockDevice
} from "@/lib/device-sessions/device-block";
import { pinDeviceSession, revokeDeviceSession } from "@/lib/device-sessions/sessions";
import {
    reportCompromisedDevice,
    type CompromiseOutcome
} from "@/lib/device-sessions/compromised-device";
import { pinExtensionSession, revokeExtensionSession } from "@/lib/extension/sessions";
import { announceDeviceRemoval, retireDevice } from "@/lib/chat/e2ee/mls-delivery";
import { deviceId as sealedDeviceIdSchema } from "@/lib/chat/e2ee/schemas";
import {
    decideLoginApproval,
    revokeDeviceSessions,
    revokeOtherSessions,
    revokeUserSession,
    trustedDeviceDetail,
    type TrustedDeviceDetail
} from "@/lib/session-directory";

const sessionIdSchema = z.string().uuid();

/** The handle a remembered browser is named by: better-auth's own identifier for
 *  the pass. Shaped rather than free text, so a malformed one is refused here
 *  instead of turning into a query nobody meant to run. */
const trustedDeviceIdSchema = z.string().regex(/^trust-device-[A-Za-z0-9_-]{1,64}$/);

/** Guess-throttling for the PIN that stands between a waiting sign-in and access. */
const APPROVAL_LIMIT = 5;
const APPROVAL_WINDOW_MS = 15 * 60 * 1000;

type SessionError =
    | "errors.unknownSession"
    | "errors.useSignOut"
    | "errors.unknownSetting"
    | "errors.sessionGone"
    | "errors.deviceForgotten"
    | "errors.unknownConnection"
    | "errors.connectionEnded"
    | "errors.deviceEnded"
    | "errors.blockOwnDevice"
    | "errors.unknownDevice";

/** One of this file's own refusals, in the reader's language. */
async function refuse(key: SessionError): Promise<{ error: string }> {
    return { error: (await getTranslations("accountSecurity"))(key) };
}

export async function revokeSessionAction(
    sessionId: unknown
): Promise<{ error?: string; stepUp?: boolean }> {
    const user = await requireUser();
    const blocked = await newDeviceRefusal(user);
    if (blocked) return localized({ error: blocked });
    const unproved = await stepUpRefusal(user, "device-security");
    if (unproved) return unproved;
    const parsed = sessionIdSchema.safeParse(sessionId);
    if (!parsed.success) return refuse("errors.unknownSession");
    if (parsed.data === user.sessionId) return refuse("errors.useSignOut");
    await revokeUserSession(user.id, parsed.data);
    // The device that session carried is retired with it: the others take its leaves out of the groups now.
    announceDeviceRemoval(user.id);
    revalidatePath("/account/sessions");
    return {};
}

/**
 * Tie one session to its address, untie it, or hand it back to the account's own
 * rule.
 *
 * Three answers rather than two, and the third is the one that matters: "follow
 * the rule" is what nearly every session holds, and without it the account-wide
 * setting would mean nothing the moment somebody touched a single row.
 *
 * No password asked for. Pinning only ever narrows where a session works, and
 * unpinning one narrows nothing that was not already the account's default - the
 * ways in are unchanged either way.
 */
export async function pinSessionAction(
    sessionId: unknown,
    pinned: unknown
): Promise<{ error?: string }> {
    const user = await requireUser();
    const blocked = await newDeviceRefusal(user);
    if (blocked) return localized({ error: blocked });
    const parsed = sessionIdSchema.safeParse(sessionId);
    if (!parsed.success) return refuse("errors.unknownSession");
    if (pinned !== null && typeof pinned !== "boolean") return refuse("errors.unknownSetting");

    // Scoped to the caller's own account, so an id from somewhere else changes
    // nothing rather than reaching another account's session.
    const written = await prisma.sessionState.updateMany({
        where: { sessionId: parsed.data, userId: user.id },
        data: { pinToAddress: pinned }
    });
    if (written.count === 0) return refuse("errors.sessionGone");

    await recordAudit({
        actorId: user.id,
        action: "account.session.pinned",
        targetType: "session",
        targetId: parsed.data,
        metadata: { pinToAddress: pinned }
    });
    revalidatePath("/account/sessions");
    return {};
}

export async function revokeOtherSessionsAction(): Promise<{
    count: number;
    error?: string;
    stepUp?: boolean;
}> {
    const user = await requireUser();
    const blocked = await newDeviceRefusal(user);
    if (blocked) return localized({ count: 0, error: blocked });
    const unproved = await stepUpRefusal(user, "device-security");
    if (unproved) return { count: 0, ...unproved };
    const count = await revokeOtherSessions(user.id, user.sessionId);
    if (count > 0) announceDeviceRemoval(user.id);
    revalidatePath("/account/sessions");
    return { count };
}

/**
 * Stop remembering one browser, so its next sign-in answers the challenge again.
 *
 * Scoped to the caller's own account inside revokeTrustedDevice, so a handle
 * lifted from somewhere else matches nothing rather than reaching another
 * account's device.
 *
 * No password is asked for, here or below: this only ever narrows the ways in,
 * and the moment somebody reaches for it is the moment a remembered device is
 * somewhere it should not be. A control that asks for more before it can take
 * access away is a control that arrives too late.
 */
export async function forgetTrustedDeviceAction(id: unknown): Promise<{ error?: string }> {
    const user = await requireUser();
    const blocked = await newDeviceRefusal(user);
    if (blocked) return localized({ error: blocked });
    const parsed = trustedDeviceIdSchema.safeParse(id);
    if (!parsed.success) return refuse("errors.deviceForgotten");
    if (!(await revokeTrustedDevice(user.id, parsed.data))) {
        return refuse("errors.deviceForgotten");
    }
    await recordAudit({ actorId: user.id, action: "account.2fa.trusted-device-revoked" });
    revalidatePath("/account/sessions");
    return {};
}

/**
 * Take one device out of the account's encrypted chats: its record and key
 * packages go, and every conversation drops it at the next member's send - the
 * same as that browser signing out. The session that registered it ends too, so
 * it cannot join again as a new device; a device from before sessions were
 * recorded keeps its session, which is why the card still says to end it. Gated like every other
 * move that reaches another device. The screen never offers this browser's own
 * row; sent anyway, it only costs this browser a fresh registration.
 */
export async function removeSealedDeviceAction(
    device: unknown
): Promise<{ error?: string; stepUp?: boolean }> {
    const user = await requireUser();
    const blocked = await newDeviceRefusal(user);
    if (blocked) return localized({ error: blocked });
    const unproved = await stepUpRefusal(user, "device-security");
    if (unproved) return unproved;
    const parsed = sealedDeviceIdSchema.safeParse(device);
    if (!parsed.success) return refuse("errors.unknownDevice");
    const known = await prisma.mlsDevice.findUnique({
        where: { userId_device: { userId: user.id, device: parsed.data } },
        select: { device: true, sessionId: true }
    });
    if (!known) return refuse("errors.unknownDevice");
    await retireDevice(user.id, parsed.data);
    // Its session ends with it, so it cannot simply join again as a new device; a
    // device that had been handed the account key leaves a rotation to do, which
    // Security then asks for (`device-handover.ts`, `sessionsEnded`).
    if (known.sessionId && known.sessionId !== user.sessionId)
        await revokeUserSession(user.id, known.sessionId);
    await recordAudit({
        actorId: user.id,
        action: "account.chat-device.removed",
        targetType: "chat-device",
        targetId: parsed.data
    });
    revalidatePath("/account/sessions");
    return {};
}

/**
 * Everything the account holds on one remembered device: the pass, the sessions
 * open on it wherever they were opened, and the passkeys it registered.
 *
 * Read on demand rather than with the page, because it is a handful of extra
 * queries for a panel most visits never open.
 */
export async function trustedDeviceAction(
    id: unknown
): Promise<{ detail?: TrustedDeviceDetail; error?: string }> {
    const user = await requireUser();
    const parsed = trustedDeviceIdSchema.safeParse(id);
    if (!parsed.success) return refuse("errors.deviceForgotten");
    const detail = await trustedDeviceDetail(user.id, user.sessionId, parsed.data);
    if (!detail) return refuse("errors.deviceForgotten");
    return { detail };
}

/**
 * Sign one device out of this account everywhere: every session it has open, on
 * every name Polaris answers on.
 *
 * The pass is left alone. Ending the sessions and forgetting the device are two
 * different decisions - a laptop that was borrowed for an afternoon needs the
 * first, one that was stolen needs both - and the panel offers them separately.
 */
export async function signOutTrustedDeviceAction(
    id: unknown
): Promise<{ count?: number; endedCurrent?: boolean; error?: string; stepUp?: boolean }> {
    const user = await requireUser();
    const blocked = await newDeviceRefusal(user);
    if (blocked) return localized({ error: blocked });
    const unproved = await stepUpRefusal(user, "device-security");
    if (unproved) return unproved;
    const parsed = trustedDeviceIdSchema.safeParse(id);
    if (!parsed.success) return refuse("errors.deviceForgotten");
    const result = await revokeDeviceSessions(user.id, user.sessionId, parsed.data);
    if (result.count > 0) announceDeviceRemoval(user.id);
    revalidatePath("/account/sessions");
    return result;
}

/** Stop remembering every browser at once. */
export async function forgetTrustedDevicesAction(): Promise<{ count: number; error?: string }> {
    const user = await requireUser();
    const blocked = await newDeviceRefusal(user);
    if (blocked) return localized({ count: 0, error: blocked });
    const count = await revokeTrustedDevices(user.id);
    if (count > 0) {
        await recordAudit({
            actorId: user.id,
            action: "account.2fa.trusted-devices-revoked",
            metadata: { count }
        });
    }
    revalidatePath("/account/sessions");
    return { count };
}

/**
 * Decide a waiting sign-in. Approving asks for the quick-unlock PIN, so the
 * attempts are throttled the way any short secret has to be; refusing is free.
 */
export async function decideLoginApprovalAction(
    sessionId: unknown,
    approve: boolean,
    pin?: string
): Promise<{ error?: string }> {
    const user = await requireUser();
    const parsed = sessionIdSchema.safeParse(sessionId);
    if (!parsed.success) return refuse("errors.unknownSession");
    if (approve === true) {
        // Letting somebody else in is the one direction that needs the wait;
        // refusing a sign-in is always allowed, from any device.
        const blocked = await newDeviceRefusal(user);
        if (blocked) return localized({ error: blocked });
        const throttle = await rateLimit(
            `signin-approval:${user.id}`,
            APPROVAL_LIMIT,
            APPROVAL_WINDOW_MS
        );
        if (!throttle.ok) {
            const t = await getTranslations("accountSecurity");
            return {
                error: t("errors.tooManyAttempts", {
                    minutes: Math.ceil(throttle.retryAfterMs / 60000)
                })
            };
        }
    }
    const result = await decideLoginApproval(
        user.id,
        parsed.data,
        approve === true,
        String(pin ?? ""),
        user.sessionId
    );
    if (!result.error) revalidatePath("/account/sessions");
    return localized(result);
}

/**
 * End a browser extension's connection.
 *
 * The same gate the other device actions pass, and for the same reason: cutting
 * off a device is an act somebody who has just arrived with a password should
 * not be able to perform before the account has decided they are its owner.
 *
 * What the extension holds stops working on its next request, which it makes
 * when it wakes and on a timer - and any vault it was let into goes with it.
 */
export async function disconnectExtensionAction(
    id: unknown
): Promise<{ error?: string; stepUp?: boolean }> {
    const user = await requireUser();
    const blocked = await newDeviceRefusal(user);
    if (blocked) return localized({ error: blocked });
    const unproved = await stepUpRefusal(user, "device-security");
    if (unproved) return unproved;
    const parsed = sessionIdSchema.safeParse(id);
    if (!parsed.success) return refuse("errors.unknownConnection");

    const ended = await revokeExtensionSession(user.id, parsed.data);
    if (!ended.revoked) return refuse("errors.connectionEnded");

    await recordAudit({
        actorId: user.id,
        action: "account.extension.disconnected",
        targetType: "extension",
        targetId: parsed.data
    });
    revalidatePath("/account/sessions");
    return {};
}

/**
 * Tie one extension's connection to its address, untie it, or hand it back to
 * the account's rule - the same three answers, and the same gate, as a session.
 */
export async function pinExtensionAction(
    id: unknown,
    pinned: unknown
): Promise<{ error?: string }> {
    const user = await requireUser();
    const blocked = await newDeviceRefusal(user);
    if (blocked) return localized({ error: blocked });
    const parsed = sessionIdSchema.safeParse(id);
    if (!parsed.success) return refuse("errors.unknownConnection");
    if (pinned !== null && typeof pinned !== "boolean") return refuse("errors.unknownSetting");

    if (!(await pinExtensionSession(user.id, parsed.data, pinned))) {
        return refuse("errors.connectionEnded");
    }
    await recordAudit({
        actorId: user.id,
        action: "account.extension.pinned",
        targetType: "extension",
        targetId: parsed.data,
        metadata: { pinToAddress: pinned }
    });
    revalidatePath("/account/sessions");
    return {};
}

/**
 * Sign a command-line sign-in (`plr login`) out.
 *
 * It is an API key underneath, so this revokes the key: the CLI's next command
 * is refused and says it was signed out. The same gate as every other device
 * action here.
 */
export async function signOutDeviceSessionAction(
    id: unknown
): Promise<{ error?: string; stepUp?: boolean }> {
    const user = await requireUser();
    const blocked = await newDeviceRefusal(user);
    if (blocked) return localized({ error: blocked });
    const unproved = await stepUpRefusal(user, "device-security");
    if (unproved) return unproved;
    const parsed = sessionIdSchema.safeParse(id);
    if (!parsed.success) return refuse("errors.unknownSession");

    if (!(await revokeDeviceSession(user.id, parsed.data))) return refuse("errors.deviceEnded");
    await recordAudit({
        actorId: user.id,
        action: "account.cli.signedOut",
        targetType: "apiKey",
        targetId: parsed.data
    });
    revalidatePath("/account/sessions");
    revalidatePath("/account/api-keys");
    return {};
}

/** Tie one CLI sign-in to its address, untie it, or hand it back to the
 *  account's rule - the same three answers, and the same gate, as a session. */
export async function pinDeviceSessionAction(
    id: unknown,
    pinned: unknown
): Promise<{ error?: string }> {
    const user = await requireUser();
    const blocked = await newDeviceRefusal(user);
    if (blocked) return localized({ error: blocked });
    const parsed = sessionIdSchema.safeParse(id);
    if (!parsed.success) return refuse("errors.unknownSession");
    if (pinned !== null && typeof pinned !== "boolean") return refuse("errors.unknownSetting");

    if (!(await pinDeviceSession(user.id, parsed.data, pinned)))
        return refuse("errors.deviceEnded");
    await recordAudit({
        actorId: user.id,
        action: "account.cli.pinned",
        targetType: "apiKey",
        targetId: parsed.data,
        metadata: { pinToAddress: pinned }
    });
    revalidatePath("/account/sessions");
    return {};
}

/** A device as the sessions screen names it: its group key, and the name and
 *  system shown on its header, kept for the audit and the blocked list. */
const deviceGroupSchema = z.object({
    key: z.string().regex(DEVICE_GROUP_KEY_PATTERN),
    label: z.string().trim().min(1).max(120),
    os: z.string().trim().min(1).max(80).nullable().default(null)
});

/** Sign out every session and app on one device. The reader's own session is
 *  spared; the group is read again from the caller's own rows. */
export async function signOutDeviceGroupAction(
    device: unknown
): Promise<{ error?: string; stepUp?: boolean }> {
    const user = await requireUser();
    const blocked = await newDeviceRefusal(user);
    if (blocked) return localized({ error: blocked });
    const unproved = await stepUpRefusal(user, "device-security");
    if (unproved) return unproved;
    const parsed = deviceGroupSchema.safeParse(device);
    if (!parsed.success) return refuse("errors.unknownDevice");
    const found = await resolveDeviceGroup(user.id, user.sessionId, parsed.data.key);
    if (!found) return refuse("errors.unknownDevice");
    await signOutDevice(user.id, found.targets, user.sessionId, parsed.data.label);
    announceDeviceRemoval(user.id);
    revalidatePath("/account/sessions");
    return {};
}

/**
 * Block a device: everything on it is signed out and it cannot sign in again
 * until it is unblocked. The device in hand is refused - it would end the page
 * the press was made on and leave nothing to undo it from - and so is one with
 * no device key, which nothing could hold a block against.
 */
export async function blockDeviceAction(
    device: unknown
): Promise<{ error?: string; stepUp?: boolean }> {
    const user = await requireUser();
    const blocked = await newDeviceRefusal(user);
    if (blocked) return localized({ error: blocked });
    const unproved = await stepUpRefusal(user, "device-security");
    if (unproved) return unproved;
    const parsed = deviceGroupSchema.safeParse(device);
    if (!parsed.success) return refuse("errors.unknownDevice");
    const found = await resolveDeviceGroup(user.id, user.sessionId, parsed.data.key);
    if (!found || found.group.deviceKeys.length === 0) return refuse("errors.unknownDevice");
    const here = await prisma.sessionState.findUnique({
        where: { sessionId: user.sessionId },
        select: { deviceKey: true }
    });
    if (found.group.here || (here?.deviceKey && found.group.deviceKeys.includes(here.deviceKey))) {
        return refuse("errors.blockOwnDevice");
    }
    await blockDevice(user.id, found.targets, user.sessionId, parsed.data.label, parsed.data.os);
    announceDeviceRemoval(user.id);
    revalidatePath("/account/sessions");
    return {};
}
/** Lift a block. Scoped to the caller, so another account's id matches nothing. */
export async function unblockDeviceAction(id: unknown): Promise<{ error?: string }> {
    const user = await requireUser();
    const blocked = await newDeviceRefusal(user);
    if (blocked) return localized({ error: blocked });
    const parsed = sessionIdSchema.safeParse(id);
    if (!parsed.success) return refuse("errors.unknownDevice");
    if (!(await unblockDevice(user.id, parsed.data))) return refuse("errors.unknownDevice");
    revalidatePath("/account/sessions");
    return {};
}

/** A lost or compromised device as the dialog names it: a device group of the
 *  table, or one session, with the name shown for it and this browser's own
 *  encrypted-chat device, which stays. */
const compromisedSchema = z.object({
    target: z.union([
        z.object({ key: z.string().regex(DEVICE_GROUP_KEY_PATTERN) }),
        z.object({ sessionId: sessionIdSchema })
    ]),
    label: z.string().trim().min(1).max(120),
    os: z.string().trim().min(1).max(80).nullable().default(null),
    keepSealedDevice: sealedDeviceIdSchema.nullable().default(null),
    removePasskeys: z.boolean().default(true)
});

/**
 * Everything a lost or compromised device could still use, taken away from
 * another device of the account (`reportCompromisedDevice`). Gated like every
 * other move that reaches another device; the device in hand is refused.
 */
export async function reportCompromisedDeviceAction(
    input: unknown
): Promise<{ outcome?: CompromiseOutcome; error?: string; stepUp?: boolean }> {
    const user = await requireUser();
    const blocked = await newDeviceRefusal(user);
    if (blocked) return localized({ error: blocked });
    const unproved = await stepUpRefusal(user, "device-security");
    if (unproved) return unproved;
    const parsed = compromisedSchema.safeParse(input);
    if (!parsed.success) return refuse("errors.unknownDevice");
    const outcome = await reportCompromisedDevice({
        userId: user.id,
        currentSessionId: user.sessionId,
        ...parsed.data
    });
    if (!outcome) return refuse("errors.unknownDevice");
    revalidatePath("/account/sessions");
    return { outcome };
}
