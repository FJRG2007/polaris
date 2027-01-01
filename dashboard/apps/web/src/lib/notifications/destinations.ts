/**
 * The places an account can have alerts sent, besides the bell and its mailbox.
 *
 * A destination's target - a webhook URL or a phone number - is envelope
 * encrypted under the same master key as every other credential here, and is
 * never read back to a client. What the UI gets is the masked hint stored beside
 * it, so the list renders without ever touching the key.
 *
 * Everything is scoped to the owning user on every query, so one account can
 * neither see nor send through another's destinations.
 */

import { loadEnv } from "@polaris/config";
import { prisma } from "@polaris/db";
import { decryptSecret, encryptSecret } from "@polaris/storage";
import {
    readMinLevel,
    detectWebhookFormat,
    type AlertMinLevel,
    maskPhone,
    maskWebhookUrl,
    type DestinationInput,
    type NotificationDestinationKind,
    type WebhookFormat
} from "@polaris/core";
import { forgetDestination } from "./preferences";
import { LISTED_SCAN_LIMIT, listEntryKey } from "@/lib/list-entry";
import { wordsFor } from "./notice-words";
import { deliveryText } from "./delivery-words";
import type { visibleProjectPage } from "@/lib/deploy-project-access";

/** Loaded when a destination is limited to projects: every notice passes through this
 *  module, and the rules on projects bring most of the server with them. */
const projectAccess = () => import("@/lib/deploy-project-access");

/** A destination as the UI sees it. Never carries the target itself. */
export interface DestinationView {
    id: string;
    kind: NotificationDestinationKind;
    name: string;
    format: WebhookFormat | null;
    /** The lowest severity sent here. */
    minLevel: AlertMinLevel;
    /** The Deploy projects it is sent alerts about; none is all of them. The name
     *  is null for one that is gone or that this account can no longer open. */
    projects: { id: string; name: string | null }[];
    /** Masked URL or number, safe to render. */
    targetHint: string;
    enabled: boolean;
    /** ok | error | untested */
    status: string;
    lastError: string | null;
    lastUsedAt: string | null;
}

/** A destination with its target decrypted. Server-side only, never returned
 *  to a client - the senders take this and nothing else. */
export interface ResolvedDestination {
    id: string;
    kind: NotificationDestinationKind;
    name: string;
    format: WebhookFormat | null;
    minLevel: AlertMinLevel;
    projectIds: readonly string[];
    targetHint: string;
    target: string;
}

const ROW_FIELDS = {
    id: true,
    kind: true,
    name: true,
    format: true,
    minLevel: true,
    projectIds: true,
    targetHint: true,
    enabled: true,
    status: true,
    lastError: true,
    lastUsedAt: true
} as const;

function toView(row: {
    id: string;
    kind: string;
    name: string;
    format: string | null;
    minLevel: string;
    projectIds: string[];
    targetHint: string;
    enabled: boolean;
    status: string;
    lastError: string | null;
    lastUsedAt: Date | null;
}): DestinationView {
    return {
        id: row.id,
        kind: row.kind === "sms" ? "sms" : "webhook",
        name: row.name,
        format: (row.format as WebhookFormat | null) ?? null,
        minLevel: readMinLevel(row.minLevel),
        projects: row.projectIds.map((id) => ({ id, name: null })),
        targetHint: row.targetHint,
        enabled: row.enabled,
        status: row.status,
        lastError: row.lastError,
        lastUsedAt: row.lastUsedAt?.toISOString() ?? null
    };
}

/** The names of these projects, of the ones this account can open. */
async function projectNames(
    userId: string,
    ids: readonly string[]
): Promise<ReadonlyMap<string, string>> {
    if (ids.length === 0) return new Map();
    const open = new Set(await (await projectAccess()).visibleProjectIds(userId));
    const rows = await prisma.project.findMany({
        where: { id: { in: ids.filter((id) => open.has(id)) } },
        select: { id: true, name: true }
    });
    return new Map(rows.map((row) => [row.id, row.name]));
}

/** The projects an account can keep a destination to, a page at a time. */
export const alertProjects: typeof visibleProjectPage = async (...asked) =>
    (await projectAccess()).visibleProjectPage(...asked);

/**
 * Send a destination alerts about these projects only, or about all of them when
 * there are none. One it already had stays even when it can no longer be opened;
 * a new one has to be the account's to open. False when one is not.
 */
export async function setDestinationProjects(
    userId: string,
    id: string,
    projectIds: readonly string[]
): Promise<boolean> {
    const row = await prisma.notificationDestination.findFirst({
        where: { id, userId },
        select: { projectIds: true }
    });
    if (!row) return false;
    const added = projectIds.filter((one) => !row.projectIds.includes(one));
    if (added.length > 0) {
        const open = new Set(await (await projectAccess()).visibleProjectIds(userId));
        if (added.some((one) => !open.has(one))) return false;
    }
    await prisma.notificationDestination.updateMany({
        where: { id, userId },
        data: { projectIds: [...projectIds] }
    });
    return true;
}

export async function listDestinations(userId: string): Promise<DestinationView[]> {
    const rows = await prisma.notificationDestination.findMany({
        where: { userId },
        orderBy: { createdAt: "asc" },
        select: ROW_FIELDS
    });
    // The stored reason is the sender's English; the owner reads it in theirs.
    const [t, names] = await Promise.all([
        wordsFor(userId, "components"),
        projectNames(userId, [...new Set(rows.flatMap((row) => row.projectIds))])
    ]);
    return rows.map((row) => {
        const stored = toView(row);
        const view = {
            ...stored,
            projects: stored.projects.map(({ id }) => ({ id, name: names.get(id) ?? null }))
        };
        return view.lastError ? { ...view, lastError: deliveryText(t, view.lastError) } : view;
    });
}

/** Whether every id belongs to this account. Guards a saved rule, so a tampered
 *  payload cannot route an account's alerts at somebody else's endpoint. */
export async function ownsDestinations(userId: string, ids: readonly string[]): Promise<boolean> {
    if (ids.length === 0) return true;
    const owned = await prisma.notificationDestination.count({
        where: { userId, id: { in: [...new Set(ids)] } }
    });
    return owned === new Set(ids).size;
}

/** What a destination is and where it points, without decrypting it. Used to
 *  describe a destination a send could not resolve. */
export async function destinationSummary(
    userId: string,
    id: string
): Promise<{ kind: NotificationDestinationKind; targetHint: string } | null> {
    const row = await prisma.notificationDestination.findFirst({
        where: { id, userId },
        select: { kind: true, targetHint: true }
    });
    if (!row) return null;
    return { kind: row.kind === "sms" ? "sms" : "webhook", targetHint: row.targetHint };
}

/** The target and shape of one destination, for a sender. Returns null when the
 *  row is gone, belongs to somebody else, is switched off, or cannot decrypt. */
export async function resolveDestination(
    userId: string,
    id: string
): Promise<ResolvedDestination | null> {
    const row = await prisma.notificationDestination.findFirst({
        where: { id, userId, enabled: true }
    });
    if (!row || !row.encryptedTarget || !row.targetNonce) return null;
    let target: string;
    try {
        target = decryptSecret(
            {
                ciphertext: Buffer.from(row.encryptedTarget),
                nonce: Buffer.from(row.targetNonce),
                keyId: row.targetKeyId ?? ""
            },
            loadEnv().POLARIS_MASTER_KEY
        );
    } catch {
        // The master key changed under it. Say nothing here; the send records
        // the failure so the destinations list shows why.
        return null;
    }
    return {
        id: row.id,
        kind: row.kind === "sms" ? "sms" : "webhook",
        name: row.name,
        format: (row.format as WebhookFormat | null) ?? null,
        minLevel: readMinLevel(row.minLevel),
        projectIds: row.projectIds,
        targetHint: row.targetHint,
        target
    };
}

/**
 * The name of the user's destination that already points where `input` does, or
 * null. Targets are stored encrypted, so the page never holds them and this is the
 * only place a repeat can be caught; the newest `LISTED_SCAN_LIMIT` of the same
 * kind are read and decrypted. One that cannot decrypt is skipped.
 */
export async function destinationWithTarget(
    userId: string,
    input: DestinationInput
): Promise<{ id: string; name: string } | null> {
    const wanted = listEntryKey(describeTarget(input).target);
    const rows = await prisma.notificationDestination.findMany({
        where: { userId, kind: input.kind },
        orderBy: { createdAt: "desc" },
        take: LISTED_SCAN_LIMIT,
        select: {
            id: true,
            name: true,
            encryptedTarget: true,
            targetNonce: true,
            targetKeyId: true
        }
    });
    const key = loadEnv().POLARIS_MASTER_KEY;
    for (const row of rows) {
        if (!row.encryptedTarget || !row.targetNonce) continue;
        try {
            const target = decryptSecret(
                {
                    ciphertext: Buffer.from(row.encryptedTarget),
                    nonce: Buffer.from(row.targetNonce),
                    keyId: row.targetKeyId ?? ""
                },
                key
            );
            if (listEntryKey(target) === wanted) return { id: row.id, name: row.name };
        } catch {
            continue;
        }
    }
    return null;
}

/** The target a destination points at, and how it should be displayed. */
function describeTarget(input: DestinationInput): {
    target: string;
    hint: string;
    format: WebhookFormat | null;
} {
    if (input.kind === "sms") {
        return { target: input.phone, hint: maskPhone(input.phone), format: null };
    }
    const format = input.format === "auto" ? detectWebhookFormat(input.url) : input.format;
    return { target: input.url, hint: maskWebhookUrl(input.url), format };
}

export async function createDestination(
    userId: string,
    input: DestinationInput
): Promise<{ destination?: DestinationView; error?: string }> {
    const { target, hint, format } = describeTarget(input);
    const blob = encryptSecret(target, loadEnv().POLARIS_MASTER_KEY);
    const row = await prisma.notificationDestination.create({
        data: {
            userId,
            kind: input.kind,
            name: input.label,
            format,
            minLevel: input.minLevel,
            targetHint: hint,
            encryptedTarget: blob.ciphertext,
            targetNonce: blob.nonce,
            targetKeyId: blob.keyId
        },
        select: ROW_FIELDS
    });
    return { destination: toView(row) };
}

/** Turn a destination on or off without losing it, or where it is routed. */
export async function setDestinationEnabled(
    userId: string,
    id: string,
    enabled: boolean
): Promise<void> {
    await prisma.notificationDestination.updateMany({ where: { id, userId }, data: { enabled } });
}

/** Change the lowest severity a destination is sent. */
export async function setDestinationMinLevel(
    userId: string,
    id: string,
    minLevel: AlertMinLevel
): Promise<void> {
    await prisma.notificationDestination.updateMany({ where: { id, userId }, data: { minLevel } });
}

/** Remove a destination and stop every rule pointing at it. */
export async function deleteDestination(userId: string, id: string): Promise<void> {
    const removed = await prisma.notificationDestination.deleteMany({ where: { id, userId } });
    if (removed.count > 0) await forgetDestination(userId, id);
}

/** Record how a send to a destination went, for the card and for troubleshooting. */
export async function recordDestinationResult(id: string, error: string | null): Promise<void> {
    await prisma.notificationDestination.updateMany({
        where: { id },
        data: { status: error ? "error" : "ok", lastError: error, lastUsedAt: new Date() }
    });
}
