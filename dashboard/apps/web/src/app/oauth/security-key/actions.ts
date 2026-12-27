"use server";

/**
 * The server steps of the security-key screen. Both resolve the session
 * directly rather than through requireUser, which would send the caller back
 * to this screen instead of answering.
 */

import { z } from "zod";
import { prisma } from "@polaris/db";
import { headers } from "next/headers";
import { auth } from "@/lib/auth";
import { resolveSession } from "@/lib/session";
import { clientIp } from "@/lib/request-context";
import { recordAudit } from "@/lib/audit-service";
import { rateLimit } from "@/lib/rate-limit-service";
import { getTranslations } from "@/lib/i18n/request";
import { describeDevice } from "@polaris/core";
import { askSignedInDevices } from "@/lib/device-approval";
import { approvalMeetsKeyStep } from "@/lib/key-step-approval";
import { collectDeviceApproval } from "@/lib/mobile/sign-in-approval";
import { announceNewPasskey } from "@/lib/passkey-announce";
import { owesPhishingResistantSignIn } from "@/lib/instance-security";
import { withGatePasswordOrProof } from "@/lib/chat/e2ee/opaque-password";
import {
    advancedProtectionEnrolled,
    confirmAccountPassword,
    sessionMeetsKeyRequirement,
    spendBackupCodeForSession
} from "@polaris/auth";

/** Guesses at a backup code: per account, and per address across accounts. */
const BACKUP_ACCOUNT_LIMIT = 5;
const BACKUP_IP_LIMIT = 20;
const BACKUP_WINDOW_MS = 15 * 60 * 1000;

/** A backup code as typed. Compared exactly as it was issued, dash included. */
const backupCodeSchema = z.string().trim().min(1).max(64);

/** The challenge a key-step request is bound to: this session and no other. */
const keyChallenge = (sessionId: string) => `key-step:${sessionId}`;

export async function requestKeyApprovalAction(): Promise<
    { ok: true; id: string; matchNumber: number } | { ok: false; reason: "unavailable" | "tooMany" }
> {
    const session = await resolveSession();
    if (!session || !(await approvalMeetsKeyStep(session.id, session.sessionId)))
        return { ok: false, reason: "unavailable" };
    const asked = await askSignedInDevices({
        userId: session.id,
        identifier: keyChallenge(session.sessionId),
        purpose: "key-step"
    });
    return asked.ok
        ? { ok: true, id: asked.id, matchNumber: asked.matchNumber }
        : { ok: false, reason: "tooMany" };
}

/** An approval vouches for this session as a scanned code does: a key was used to give it. */
export async function keyApprovalStatusAction(
    id: unknown
): Promise<
    | { state: "pending" | "expired" }
    | { state: "denied"; reason: "not-me" | "mismatch" }
    | { state: "approved"; code: string }
> {
    const parsed = z.string().uuid().safeParse(id);
    const session = await resolveSession();
    if (!parsed.success || !session) return { state: "expired" };
    const found = await collectDeviceApproval(
        keyChallenge(session.sessionId),
        parsed.data,
        "key-step"
    );
    if (found.state !== "approved") return found;
    if (found.userId !== session.id || !found.approvedBy) return { state: "expired" };
    const approver = await prisma.session.findFirst({
        where: { id: found.approvedBy, userId: session.id, expiresAt: { gt: new Date() } },
        select: { userAgent: true }
    });
    if (!approver || !(await sessionMeetsKeyRequirement(found.approvedBy)))
        return { state: "expired" };
    await prisma.sessionState.updateMany({
        where: { sessionId: session.sessionId, userId: session.id },
        data: {
            keyVouched: true,
            authorizedBySessionId: found.approvedBy,
            authorizedByDevice: approver.userAgent ? describeDevice(approver.userAgent) : null
        }
    });
    await recordAudit({
        actorId: session.id,
        action: "account.signin.key-approved",
        sessionId: session.sessionId,
        metadata: { authorizedBy: found.approvedBy }
    });
    return { state: "approved", code: "" };
}

/** Prove the account password before a new passkey is registered, as Account > Security does.
 *  Takes the password or its OPAQUE proof (`gatePasswordToSend`). */
export async function confirmPasswordForKeyAction(password: unknown): Promise<{ error?: string }> {
    const session = await resolveSession();
    if (!session) return { error: (await getTranslations("auth"))("securityKey.signedOut") };
    const ok = await withGatePasswordOrProof(session, password ?? "", (given) =>
        confirmAccountPassword(auth, session.id, session.sessionId, given)
    );
    if (!ok) return { error: (await getTranslations("accountSecurity"))("known.wrongPassword") };
    return {};
}

/** Log and announce the passkey just registered here, once. A backup code
 *  spent here opened the way for this one key, so that way closes now. */
export async function noteKeyAddedAction(): Promise<void> {
    const session = await resolveSession();
    if (!session) return;
    await prisma.sessionState
        .updateMany({ where: { sessionId: session.sessionId }, data: { keyRecoveryAt: null } })
        .catch(() => undefined);
    await announceNewPasskey(session.id);
}

/**
 * The last resort when the account's keys are not to hand: spend one of its
 * two-factor backup codes. It does not let this session in - it lets it
 * register a new key, here and for a short while, and signing in with that key
 * is what meets the requirement. Not offered under advanced protection, which
 * accepts nothing a phished password and printout could stand in for.
 */
export async function spendBackupCodeForKeyAction(code: unknown): Promise<{ error?: string }> {
    const t = await getTranslations("auth");
    const session = await resolveSession();
    if (!session) return { error: t("securityKey.signedOut") };
    const parsed = backupCodeSchema.safeParse(code);
    if (!parsed.success) return { error: t("securityKey.backup.invalid") };
    if (
        (await advancedProtectionEnrolled(session.id)) ||
        !(await owesPhishingResistantSignIn(session.id, session.sessionId))
    ) {
        return { error: t("securityKey.backup.unavailable") };
    }

    const ip = (await clientIp()) ?? "unknown";
    const [byAccount, byAddress] = await Promise.all([
        rateLimit(`key-backup:${session.id}`, BACKUP_ACCOUNT_LIMIT, BACKUP_WINDOW_MS),
        rateLimit(`key-backup-ip:${ip}`, BACKUP_IP_LIMIT, BACKUP_WINDOW_MS)
    ]);
    if (!byAccount.ok || !byAddress.ok) {
        const wait = Math.max(byAccount.retryAfterMs, byAddress.retryAfterMs);
        return {
            error: (await getTranslations("accountSecurity"))("errors.tooManyAttempts", {
                minutes: Math.max(1, Math.ceil(wait / 60000))
            })
        };
    }

    if (!(await spendBackupCodeForSession(auth, await headers(), parsed.data))) {
        return { error: t("securityKey.backup.invalid") };
    }
    await prisma.sessionState.updateMany({
        where: { sessionId: session.sessionId },
        data: { keyRecoveryAt: new Date() }
    });
    await recordAudit({
        actorId: session.id,
        action: "account.signin.key-backup-code",
        sessionId: session.sessionId
    });
    return {};
}
