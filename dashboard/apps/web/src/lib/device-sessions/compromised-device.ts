/**
 * "This device was lost or compromised", pressed on another device of the same
 * account: everything that device could still use to reach the account is taken
 * away in one go, instead of the owner finding and pressing five controls on two
 * screens while the device is in somebody else's hands.
 *
 * What it does, in order, every step scoped to the caller's own rows:
 *
 * 1. Ends every session, device sign-in and extension connection on it, and
 *    blocks it when it identifies itself with a device key (`blockDevice`).
 * 2. Forgets every remembered browser, so the next sign-in anywhere asks for the
 *    second factor again. All of them, not one: a pass is matched to a browser by
 *    the description it sent, which the lost device can repeat.
 * 3. Removes the passkeys that were registered from it (matched by the browser
 *    description they were made with), and the encrypted-chat lock each one
 *    opened, never the last one the instance requires.
 * 4. Retires every encrypted-chat device of the account except the browser the
 *    press was made on. Each conversation drops them at the next send, so nothing
 *    said after this is sealed to the lost device's leaf; the account's other
 *    browsers rejoin by themselves the next time they open a conversation.
 *
 * 5. Reaches past the account (`./compromised-reach`): the other accounts signed
 *    in on the same browser or computer are signed out there, and only there;
 *    the owners and administrators of the reporter's organizations are told;
 *    organization tokens, readable organization secrets and open share links are
 *    listed for review, never revoked, rotated or deleted on a guess.
 *
 * What it cannot do, and the screen says so: anything the device already opened
 * stays readable on it, and its copy of the account key is not replaced (the
 * account key has a single version today, VULN-0058). Changing the password is
 * the step that keeps whoever has it from signing back in.
 *
 * Prior art: Signal and WhatsApp unlink a linked device from the primary one;
 * Bitwarden "Deauthorize sessions"; 1Password "Sign out of all devices" from
 * another device. Server-only.
 */

import { requestRotation } from "@/lib/chat/e2ee/account-key-rotation";
import { prisma } from "@polaris/db";
import { recordAudit } from "@/lib/audit-service";
import { revokeTrustedDevices } from "@polaris/auth";
import { notify } from "@/lib/notifications/dispatch";
import { wordsFor } from "@/lib/notifications/notice-words";
import { retireDevice } from "@/lib/chat/e2ee/mls-delivery";
import { phishingResistantRequiredFor } from "@/lib/instance-security";
import {
    blockDevice,
    resolveDeviceGroup,
    signOutDevice,
    type DeviceTargets
} from "@/lib/device-sessions/device-block";
import {
    lostDeviceMarks,
    openShareLinks,
    reachOrganizations,
    signOutOtherAccounts,
    type OrgSecretsForRotation,
    type OrgTokenForReview
} from "@/lib/device-sessions/compromised-reach";

/** At most this many encrypted-chat devices are retired per press (the page lists 100). */
const SEALED_DEVICE_LIMIT = 100;

/** Which device was lost: a device group from the sessions table, or a single session. */
export type CompromisedTarget = { readonly key: string } | { readonly sessionId: string };

export interface CompromiseOutcome {
    readonly signedOut: number;
    readonly blocked: boolean;
    readonly trustedForgotten: number;
    readonly passkeysRemoved: number;
    readonly passkeysKept: number;
    readonly sealedRetired: number;
    /** Other accounts signed out on the same device, and how many sessions. */
    readonly otherAccounts: number;
    readonly otherSessions: number;
    /** Organizations whose owners and administrators were told. */
    readonly orgsNotified: number;
    readonly orgTokens: readonly OrgTokenForReview[];
    readonly orgSecrets: readonly OrgSecretsForRotation[];
    readonly shareLinks: number;
}

const NO_TARGETS: Omit<DeviceTargets, "sessionIds"> = {
    deviceKeys: [],
    deviceSessionIds: [],
    extensionIds: []
};

/** The rows the target names, read again from the caller's own account. Null
 *  when it is gone, or when it is the device the press was made on. */
async function resolveTargets(
    userId: string,
    currentSessionId: string,
    target: CompromisedTarget
): Promise<DeviceTargets | null> {
    if ("key" in target) {
        const found = await resolveDeviceGroup(userId, currentSessionId, target.key);
        if (!found || found.group.here) return null;
        return found.targets;
    }
    if (target.sessionId === currentSessionId) return null;
    const session = await prisma.session.findFirst({
        where: { id: target.sessionId, userId },
        select: { id: true }
    });
    return session ? { ...NO_TARGETS, sessionIds: [session.id] } : null;
}

/** Remove the passkeys made from these browsers, and the chat lock each opened.
 *  Where the instance requires a passkey, the account keeps at least one. */
async function removeDevicePasskeys(
    userId: string,
    userAgents: readonly string[]
): Promise<{ removed: number; kept: number }> {
    if (userAgents.length === 0) return { removed: 0, kept: 0 };
    const [made, total, required] = await Promise.all([
        prisma.passkey.findMany({
            where: { userId, userAgent: { in: [...userAgents] } },
            select: { id: true, credentialID: true, disabledAt: true },
            orderBy: { createdAt: "asc" },
            take: 50
        }),
        prisma.passkey.count({ where: { userId, disabledAt: null } }),
        phishingResistantRequiredFor(userId)
    ]);
    const enabled = made.filter((row) => row.disabledAt === null);
    const removable = required
        ? [
              ...made.filter((row) => row.disabledAt !== null),
              ...enabled.slice(0, Math.max(0, Math.min(enabled.length, total - 1)))
          ]
        : made;
    if (removable.length === 0) return { removed: 0, kept: made.length };
    const ids = removable.map((row) => row.id);
    const credentials = removable.map((row) => row.credentialID);
    const [removed] = await prisma.$transaction([
        prisma.passkey.deleteMany({ where: { userId, id: { in: ids } } }),
        prisma.vaultPasskey.deleteMany({ where: { userId, credentialId: { in: credentials } } }),
        prisma.chatAccountKeyLock.deleteMany({
            where: { userId, kind: "passkey-prf", lockId: { in: credentials } }
        })
    ]);
    return { removed: removed.count, kept: made.length - removed.count };
}

/** Retire every encrypted-chat device of the account but the one named as this browser's. */
async function retireSealedDevices(userId: string, keep: string | null): Promise<number> {
    const devices = await prisma.mlsDevice.findMany({
        where: { userId, ...(keep ? { device: { not: keep } } : {}) },
        select: { device: true },
        orderBy: { lastSeenAt: "desc" },
        take: SEALED_DEVICE_LIMIT
    });
    for (const { device } of devices) await retireDevice(userId, device);
    return devices.length;
}

export async function reportCompromisedDevice(input: {
    userId: string;
    currentSessionId: string;
    target: CompromisedTarget;
    label: string;
    os: string | null;
    /** This browser's own encrypted-chat device, which stays. Null when it has none. */
    keepSealedDevice: string | null;
    removePasskeys: boolean;
}): Promise<CompromiseOutcome | null> {
    const targets = await resolveTargets(input.userId, input.currentSessionId, input.target);
    if (!targets) return null;

    // Read before the sessions go: the passkeys are matched by the browsers they held.
    // A passkey made from the browser in hand is never one of them, even when the
    // lost device runs the same browser on the same system and describes itself alike.
    // The device's marks go with its sessions too, and are what reach the other accounts on it.
    const [browsers, here, marks] = await Promise.all([
        targets.sessionIds.length
            ? prisma.session.findMany({
                  where: { userId: input.userId, id: { in: [...targets.sessionIds] } },
                  select: { userAgent: true }
              })
            : [],
        prisma.session.findUnique({
            where: { id: input.currentSessionId },
            select: { userAgent: true }
        }),
        lostDeviceMarks(input.userId, input.currentSessionId, targets)
    ]);
    const userAgents = [
        ...new Set(
            browsers
                .map((row) => row.userAgent)
                .filter((ua): ua is string => !!ua && ua !== here?.userAgent)
        )
    ];

    const blocked = targets.deviceKeys.length > 0;
    const signedOut = blocked
        ? await blockDevice(input.userId, targets, input.currentSessionId, input.label, input.os)
        : await signOutDevice(input.userId, targets, input.currentSessionId, input.label);
    const trustedForgotten = await revokeTrustedDevices(input.userId);
    const passkeys = input.removePasskeys
        ? await removeDevicePasskeys(input.userId, userAgents)
        : { removed: 0, kept: 0 };
    const sealedRetired = await retireSealedDevices(input.userId, input.keepSealedDevice);
    // The lost device still holds a copy of the account key: the owner is asked to rotate it
    // (VULN-0058), from this browser now when it holds the key, or from Security on the next visit.
    await requestRotation(input.userId).catch((caught: unknown) => {
        console.error(
            "polaris: a key rotation could not be requested after a lost device:",
            caught
        );
    });
    const others = await signOutOtherAccounts(input.userId, marks).catch((caught: unknown) => {
        console.error("polaris: the other accounts on a lost device could not be reached:", caught);
        return { accounts: 0, sessions: 0 };
    });
    const orgs = await reachOrganizations(input.userId, { tell: signedOut > 0 }).catch(
        (caught: unknown) => {
            console.error(
                "polaris: a lost device could not be reported to the organizations:",
                caught
            );
            return { orgsNotified: 0, orgTokens: [], orgSecrets: [] };
        }
    );
    const shareLinks = await openShareLinks(input.userId).catch((caught: unknown) => {
        console.error(
            "polaris: the open share links could not be counted after a lost device:",
            caught
        );
        return 0;
    });

    const outcome: CompromiseOutcome = {
        signedOut,
        blocked,
        trustedForgotten,
        passkeysRemoved: passkeys.removed,
        passkeysKept: passkeys.kept,
        sealedRetired,
        otherAccounts: others.accounts,
        otherSessions: others.sessions,
        orgsNotified: orgs.orgsNotified,
        orgTokens: orgs.orgTokens,
        orgSecrets: orgs.orgSecrets,
        shareLinks
    };
    await recordAudit({
        actorId: input.userId,
        action: "account.device.compromised",
        // Counts only: which accounts shared the device is never written where the reporter reads.
        metadata: {
            device: input.label,
            ...outcome,
            orgTokens: outcome.orgTokens.length,
            orgSecrets: outcome.orgSecrets.reduce((sum, row) => sum + row.count, 0)
        }
    });
    const t = await wordsFor(input.userId, "notices");
    await notify({
        userId: input.userId,
        // The catalog's critical "used by somebody else" event: it reaches every
        // channel the account has, which is the point when a device is not theirs.
        event: "account.session.compromised",
        title: t("compromised.title", { device: input.label }),
        body: t("compromised.body"),
        href: "/account/sessions"
    }).catch((caught: unknown) => {
        console.error("polaris: the lost-device notice could not be sent:", caught);
    });
    return outcome;
}
