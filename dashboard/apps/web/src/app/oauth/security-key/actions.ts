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
import { announceNewPasskey } from "@/lib/passkey-announce";
import { owesPhishingResistantSignIn } from "@/lib/instance-security";
import { withGatePasswordOrProof } from "@/lib/chat/e2ee/opaque-password";
import {
    advancedProtectionEnrolled,
    confirmAccountPassword,
    spendBackupCodeForSession
} from "@polaris/auth";

/** Guesses at a backup code: per account, and per address across accounts. */
const BACKUP_ACCOUNT_LIMIT = 5;
const BACKUP_IP_LIMIT = 20;
const BACKUP_WINDOW_MS = 15 * 60 * 1000;

/** A backup code as typed. Compared exactly as it was issued, dash included. */
const backupCodeSchema = z.string().trim().min(1).max(64);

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
