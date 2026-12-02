/**
 * Webhooks into a session: a URL somebody gives another service, which then
 * posts into one of their sessions - a build finishing, a monitor firing -
 * and wakes it, the way a message typed there would.
 *
 * The URL names the hook by an unguessable id, and every delivery is checked
 * in this order before anything is read from the database beyond that one
 * indexed row: the body's size (capped while it is read), the HMAC signature
 * and its timestamp (`session-webhook-sign.ts`, constant time), the hook's
 * rate, and the delivery id against the ones already accepted inside the
 * window - a unique index, so two copies racing each other still land once.
 * Only then is the payload handed to the session (`session-deliver.ts`):
 * queued behind a running turn, starting a finished session again.
 *
 * A hook belongs to the session's starter, and only they create, list or
 * revoke one. Its secret is sealed with the master key and shown once.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { loadEnv } from "@polaris/config";
import { decryptSecret, encryptSecret } from "@polaris/storage";
import { rateLimit } from "@/lib/rate-limit-service";
import { deliverIntoSession } from "@/lib/agents/session-deliver";
import {
    SIGNATURE_WINDOW_S,
    newWebhookPublicId,
    newWebhookSecret,
    verifyWebhookSignature,
    webhookMessage,
    type SignatureVerdict
} from "@/lib/agents/session-webhook-sign";

/** Live hooks one session may hold. */
export const WEBHOOKS_PER_SESSION = 5;
/** Deliveries one hook takes in a minute. */
export const WEBHOOK_DELIVERIES_PER_MINUTE = 30;
const MINUTE_MS = 60_000;

/** A hook as its owner sees it. The secret is never part of this. */
export interface SessionWebhookView {
    readonly id: string;
    readonly name: string;
    /** The path to post to, on this Polaris. */
    readonly path: string;
    readonly createdAt: string;
    readonly lastDeliveredAt: string | null;
    readonly deliveries: number;
}

export function webhookPath(publicId: string): string {
    return `/api/hooks/sessions/${publicId}`;
}

function seal(secret: string) {
    const blob = encryptSecret(secret, loadEnv().POLARIS_MASTER_KEY);
    return {
        encryptedSecret: Buffer.from(blob.ciphertext),
        secretNonce: Buffer.from(blob.nonce),
        secretKeyId: blob.keyId
    };
}

function unseal(row: { encryptedSecret: Uint8Array; secretNonce: Uint8Array; secretKeyId: string }): string | null {
    try {
        return decryptSecret(
            {
                ciphertext: Buffer.from(row.encryptedSecret),
                nonce: Buffer.from(row.secretNonce),
                keyId: row.secretKeyId
            },
            loadEnv().POLARIS_MASTER_KEY
        );
    } catch {
        return null;
    }
}

const VIEW_SELECT = {
    id: true,
    name: true,
    publicId: true,
    createdAt: true,
    lastDeliveredAt: true,
    deliveries: true
} as const;

function viewOf(row: {
    id: string;
    name: string;
    publicId: string;
    createdAt: Date;
    lastDeliveredAt: Date | null;
    deliveries: number;
}): SessionWebhookView {
    return {
        id: row.id,
        name: row.name,
        path: webhookPath(row.publicId),
        createdAt: row.createdAt.toISOString(),
        lastDeliveredAt: row.lastDeliveredAt?.toISOString() ?? null,
        deliveries: row.deliveries
    };
}

/** Whether `sessionId` is a session this person started. */
async function startedBy(userId: string, sessionId: string): Promise<boolean> {
    const row = await prisma.agentSession.findFirst({ where: { id: sessionId, startedById: userId }, select: { id: true } });
    return row !== null;
}

/** The live hooks of one of the person's sessions, or null when it is not theirs. */
export async function listSessionWebhooks(userId: string, sessionId: string): Promise<SessionWebhookView[] | null> {
    if (!(await startedBy(userId, sessionId))) return null;
    const rows = await prisma.agentSessionWebhook.findMany({
        where: { sessionId, ownerId: userId, revokedAt: null },
        orderBy: { createdAt: "desc" },
        take: WEBHOOKS_PER_SESSION,
        select: VIEW_SELECT
    });
    return rows.map(viewOf);
}

export type WebhookRefusal = "notFound" | "tooMany";

/** Create a hook into one of the person's sessions. The secret is in the
 *  answer and nowhere else afterwards. */
export async function createSessionWebhook(
    userId: string,
    sessionId: string,
    name: string
): Promise<{ hook: SessionWebhookView; secret: string } | { refusal: WebhookRefusal }> {
    if (!(await startedBy(userId, sessionId))) return { refusal: "notFound" };
    const held = await prisma.agentSessionWebhook.count({ where: { sessionId, revokedAt: null } });
    if (held >= WEBHOOKS_PER_SESSION) return { refusal: "tooMany" };
    const secret = newWebhookSecret();
    const row = await prisma.agentSessionWebhook.create({
        data: { sessionId, ownerId: userId, name: name.trim().slice(0, 80), publicId: newWebhookPublicId(), ...seal(secret) },
        select: VIEW_SELECT
    });
    return { hook: viewOf(row), secret };
}

/** Revoke one of the person's hooks: its URL stops answering at once. */
export async function revokeSessionWebhook(userId: string, hookId: string): Promise<boolean> {
    const { count } = await prisma.agentSessionWebhook.updateMany({
        where: { id: hookId, ownerId: userId, revokedAt: null },
        data: { revokedAt: new Date() }
    });
    return count > 0;
}

/** What a delivery came to, as the route answers it. */
export type InboundOutcome =
    | { status: 202; delivery: "sent" | "queued" | "reopened" }
    | { status: 200; delivery: "duplicate" }
    | { status: 401; reason: Exclude<SignatureVerdict, "ok"> }
    | { status: 404 }
    | { status: 409; reason: string }
    | { status: 413 }
    | { status: 429; retryAfter: number };

/** The ports a delivery reaches, so every refusal is asserted without a database. */
export interface InboundPorts {
    hook(publicId: string): Promise<{
        id: string;
        sessionId: string;
        ownerId: string;
        name: string;
        revokedAt: Date | null;
        encryptedSecret: Uint8Array;
        secretNonce: Uint8Array;
        secretKeyId: string;
    } | null>;
    secret(row: { encryptedSecret: Uint8Array; secretNonce: Uint8Array; secretKeyId: string }): string | null;
    throttle(hookId: string): Promise<number | null>;
    /** False when this delivery id was already accepted. */
    remember(hookId: string, deliveryId: string, now: Date): Promise<boolean>;
    deliver: typeof deliverIntoSession;
    delivered(hookId: string, now: Date): Promise<void>;
}

const PORTS: InboundPorts = {
    hook: (publicId) =>
        prisma.agentSessionWebhook.findUnique({
            where: { publicId },
            select: {
                id: true,
                sessionId: true,
                ownerId: true,
                name: true,
                revokedAt: true,
                encryptedSecret: true,
                secretNonce: true,
                secretKeyId: true
            }
        }),
    secret: unseal,
    throttle: async (hookId) => {
        const result = await rateLimit(`session-webhook:${hookId}`, WEBHOOK_DELIVERIES_PER_MINUTE, MINUTE_MS);
        return result.ok ? null : Math.max(1, Math.ceil(result.retryAfterMs / 1000));
    },
    remember: async (hookId, deliveryId, now) => {
        // What fell out of the window can no longer be replayed (its
        // timestamp is refused), so it need not be kept.
        await prisma.agentSessionWebhookDelivery
            .deleteMany({ where: { hookId, createdAt: { lt: new Date(now.getTime() - 2 * SIGNATURE_WINDOW_S * 1000) } } })
            .catch(() => undefined);
        try {
            await prisma.agentSessionWebhookDelivery.create({ data: { hookId, deliveryId }, select: { id: true } });
            return true;
        } catch (error) {
            if ((error as { code?: string }).code === "P2002") return false;
            throw error;
        }
    },
    deliver: deliverIntoSession,
    delivered: async (hookId, now) => {
        await prisma.agentSessionWebhook.update({
            where: { id: hookId },
            data: { lastDeliveredAt: now, deliveries: { increment: 1 } },
            select: { id: true }
        });
    }
};

/** A public id has this shape; anything else is not looked up at all. */
const PUBLIC_ID = /^[A-Za-z0-9_-]{16,64}$/;

/** Take one delivery. `body` is null when it was larger than allowed. */
export async function receiveSessionWebhook(
    input: {
        publicId: string;
        body: string | null;
        timestamp: string | null;
        deliveryId: string | null;
        signature: string | null;
        now?: Date;
    },
    ports: InboundPorts = PORTS
): Promise<InboundOutcome> {
    const now = input.now ?? new Date();
    if (!PUBLIC_ID.test(input.publicId)) return { status: 404 };
    const hook = await ports.hook(input.publicId);
    // A revoked hook answers exactly like one that never existed.
    if (!hook || hook.revokedAt) return { status: 404 };
    if (input.body === null) return { status: 413 };
    const secret = ports.secret(hook);
    if (!secret) return { status: 404 };
    const verdict = verifyWebhookSignature({
        secret,
        timestamp: input.timestamp,
        deliveryId: input.deliveryId,
        signature: input.signature,
        body: input.body,
        now
    });
    if (verdict !== "ok") return { status: 401, reason: verdict };
    // Counted only once the sender proved it holds the secret: somebody who
    // only learned the URL cannot spend the hook's rate and lock out the
    // service that really posts to it.
    const wait = await ports.throttle(hook.id);
    if (wait !== null) return { status: 429, retryAfter: wait };
    const deliveryId = input.deliveryId!;
    if (!(await ports.remember(hook.id, deliveryId, now))) return { status: 200, delivery: "duplicate" };
    const result = await ports.deliver(hook.sessionId, hook.ownerId, webhookMessage(hook.name, deliveryId, input.body));
    if ("refusal" in result) return { status: 409, reason: result.refusal };
    await ports.delivered(hook.id, now).catch(() => undefined);
    return { status: 202, delivery: result.outcome };
}
