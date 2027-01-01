/**
 * Signed webhooks: an account's own endpoints that Polaris posts its alerts to.
 *
 * Unlike an alert destination, which reshapes an alert for a chat app, these are
 * for a program. Every body is Polaris's own JSON and is signed, so the endpoint
 * can prove it came from here:
 *
 *   X-Polaris-Timestamp: <unix seconds>
 *   X-Polaris-Signature: sha256=<hex HMAC-SHA256(secret, "<timestamp>.<body>")>
 *
 * Each alert becomes a delivery row first and is sent from that row, so an
 * endpoint that is down gets it later: retries at 1m, 5m, 30m, 2h and 6h. A row
 * is claimed with a conditional update before it is sent, so two runners - the
 * request that raised the alert and the background job - never send it twice. An
 * endpoint whose deliveries run out of attempts five times in a row is switched
 * off, and its owner is told.
 *
 * The URL and the secret are envelope encrypted like every other credential here
 * and never read back to a client; the secret is shown once, when it is made.
 *
 * An endpoint may also be sent what installed apps report (`queueAppEventHooks`),
 * the events their manifests declare, each only while its owner may see it.
 *
 * An endpoint may also carry extra headers and a sign-in (`outbound-request.ts`),
 * sent before Polaris's own headers, which they can never replace.
 */

import { prisma } from "@polaris/db";
import { loadEnv } from "@polaris/config";
import { userHasPermission } from "@polaris/auth";
import { createHmac, randomBytes } from "node:crypto";
import { decryptSecret, encryptSecret } from "@polaris/storage";
import {
    hookAppEvent,
    hookEventId,
    MAX_OUTBOUND_WEBHOOKS,
    maskWebhookUrl,
    type NotificationLevel,
    type OutboundWebhookInput,
    type WebhookRequestInput
} from "@polaris/core";
import * as request from "./outbound-request";
import { rateLimit } from "@/lib/rate-limit-service";
import { configuredRequest, reachable, RefusedAddressError, safeUrl } from "@/lib/safe-fetch";
import { listEntryKey } from "@/lib/list-entry";

const MINUTE = 60_000;

/** When each retry is due, counted from the attempt before it. */
export const RETRY_DELAYS_MS = [
    MINUTE,
    5 * MINUTE,
    30 * MINUTE,
    2 * 60 * MINUTE,
    6 * 60 * MINUTE
] as const;

/** Deliveries in a row that ran out of attempts before an endpoint is switched off. */
export const DISABLE_AFTER_FAILURES = 5;

/** How long the delivery log is kept. */
export const LOG_RETENTION_MS = 30 * 24 * 60 * MINUTE;

/** How long a claimed row is held before another runner may take it, should the
 *  one that claimed it die partway through. Longer than a send can take. */
const CLAIM_MS = 2 * MINUTE;

const SEND_TIMEOUT_MS = 10_000;

/** Rows one background pass sends at most; the rest wait for the next minute. */
const PASS_LIMIT = 200;

/** Why a delivery failed, as a code the page puts into words. */
export type DeliveryErrorCode =
    "refused" | "redirect" | "http" | "timeout" | "network" | "unreadable" | "disabled";

/** What a webhook body carries. Stored as sent, so a redelivery is the same bytes. */
export interface OutboundPayload {
    event: string;
    level: NotificationLevel;
    title: string;
    body: string | null;
    url: string | null;
    at: string;
}

/** An endpoint as the page sees it. Never the URL or the secret. */
export interface OutboundHookView {
    id: string;
    name: string;
    urlHint: string;
    events: string[];
    /** The extra headers and sign-in: names and whether each secret is set. */
    request: request.WebhookRequestView;
    enabled: boolean;
    consecutiveFailures: number;
    disabledReason: string | null;
    lastDeliveryAt: string | null;
    createdAt: string;
}

export interface OutboundDeliveryView {
    id: string;
    event: string;
    status: "pending" | "sent" | "failed";
    attempts: number;
    nextAttemptAt: string | null;
    responseStatus: number | null;
    error: DeliveryErrorCode | null;
    durationMs: number | null;
    createdAt: string;
}

export interface DeliveryPage {
    items: OutboundDeliveryView[];
    nextCursor: string | null;
}

/** The reasons a request here is refused, as codes the page puts into words. */
export type HookRefusal =
    "limit" | "rateLimited" | "unreachable" | "notFound" | "missingSecret" | "taken";

const HOOK_FIELDS = {
    id: true,
    name: true,
    urlHint: true,
    events: true,
    requestConfig: true,
    enabled: true,
    consecutiveFailures: true,
    disabledReason: true,
    lastDeliveryAt: true,
    createdAt: true
} as const;

type HookRow = {
    id: string;
    name: string;
    urlHint: string;
    events: string[];
    requestConfig: unknown;
    enabled: boolean;
    consecutiveFailures: number;
    disabledReason: string | null;
    lastDeliveryAt: Date | null;
    createdAt: Date;
};

function toView(row: HookRow): OutboundHookView {
    return {
        id: row.id,
        name: row.name,
        urlHint: row.urlHint,
        events: row.events,
        request: request.configView(request.readConfig(row.requestConfig)),
        enabled: row.enabled,
        consecutiveFailures: row.consecutiveFailures,
        disabledReason: row.disabledReason,
        lastDeliveryAt: row.lastDeliveryAt?.toISOString() ?? null,
        createdAt: row.createdAt.toISOString()
    };
}

const DELIVERY_FIELDS = {
    id: true,
    event: true,
    status: true,
    attempts: true,
    nextAttemptAt: true,
    responseStatus: true,
    error: true,
    durationMs: true,
    createdAt: true
} as const;

const ERROR_CODES: readonly DeliveryErrorCode[] = [
    "refused",
    "redirect",
    "http",
    "timeout",
    "network",
    "unreadable",
    "disabled"
];

function toDeliveryView(row: {
    id: string;
    event: string;
    status: string;
    attempts: number;
    nextAttemptAt: Date | null;
    responseStatus: number | null;
    error: string | null;
    durationMs: number | null;
    createdAt: Date;
}): OutboundDeliveryView {
    const status = row.status === "sent" || row.status === "failed" ? row.status : "pending";
    const error = ERROR_CODES.includes(row.error as DeliveryErrorCode)
        ? (row.error as DeliveryErrorCode)
        : null;
    return {
        id: row.id,
        event: hookAppEvent(row.event) ?? row.event,
        status,
        attempts: row.attempts,
        nextAttemptAt: row.nextAttemptAt?.toISOString() ?? null,
        responseStatus: row.responseStatus,
        error,
        durationMs: row.durationMs,
        createdAt: row.createdAt.toISOString()
    };
}

/** The value of X-Polaris-Signature for one body. */
export function signPayload(secret: string, timestamp: number, body: string): string {
    return `sha256=${createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex")}`;
}

/** A fresh signing secret: 32 random bytes, prefixed so it is recognizable. */
export function newSigningSecret(): string {
    return `whsec_${randomBytes(32).toString("base64url")}`;
}

function seal(value: string): { ciphertext: Uint8Array; nonce: Uint8Array; keyId: string } {
    const blob = encryptSecret(value, loadEnv().POLARIS_MASTER_KEY);
    return { ciphertext: blob.ciphertext, nonce: blob.nonce, keyId: blob.keyId };
}

function open(ciphertext: Uint8Array, nonce: Uint8Array, keyId: string | null): string {
    return decryptSecret(
        { ciphertext: Buffer.from(ciphertext), nonce: Buffer.from(nonce), keyId: keyId ?? "" },
        loadEnv().POLARIS_MASTER_KEY
    );
}

/** Count one create, test or redelivery against the account. */
async function allowed(userId: string, action: "create" | "test" | "redeliver"): Promise<boolean> {
    const limits = { create: 10, test: 20, redeliver: 30 } as const;
    const result = await rateLimit(
        `outbound-hook:${action}:${userId}`,
        limits[action],
        10 * MINUTE
    );
    return result.ok;
}

/** Whether an address may be posted to: http(s), no credentials, a public host. */
async function addressAllowed(address: string): Promise<boolean> {
    const url = safeUrl(address, Number.POSITIVE_INFINITY);
    return url !== null && (await reachable(url.hostname));
}

export async function listOutboundHooks(userId: string): Promise<OutboundHookView[]> {
    const rows = await prisma.outboundWebhook.findMany({
        where: { userId },
        orderBy: { createdAt: "asc" },
        take: MAX_OUTBOUND_WEBHOOKS,
        select: HOOK_FIELDS
    });
    return rows.map(toView);
}

/**
 * The user's endpoint already posting to this URL, or null. The URL is stored
 * encrypted, so the page cannot tell and this is where the repeat is caught; the
 * user's endpoints are capped (`MAX_OUTBOUND_WEBHOOKS`), so reading them is bounded.
 */
export async function outboundHookTo(
    userId: string,
    url: string
): Promise<{ id: string; name: string } | null> {
    const wanted = listEntryKey(url);
    if (!wanted) return null;
    const rows = await prisma.outboundWebhook.findMany({
        where: { userId },
        select: { id: true, name: true, encryptedUrl: true, urlNonce: true, urlKeyId: true },
        take: MAX_OUTBOUND_WEBHOOKS
    });
    const found = rows.find((row) => {
        try {
            return listEntryKey(open(row.encryptedUrl, row.urlNonce, row.urlKeyId)) === wanted;
        } catch {
            return false;
        }
    });
    return found ? { id: found.id, name: found.name } : null;
}

/** Add an endpoint. The secret is returned here and never again. */
export async function createOutboundHook(
    userId: string,
    input: OutboundWebhookInput
): Promise<{ hook: OutboundHookView; secret: string } | { error: HookRefusal }> {
    if (!(await allowed(userId, "create"))) return { error: "rateLimited" };
    const count = await prisma.outboundWebhook.count({ where: { userId } });
    if (count >= MAX_OUTBOUND_WEBHOOKS) return { error: "limit" };
    if (await outboundHookTo(userId, input.url)) return { error: "taken" };
    if (!(await addressAllowed(input.url))) return { error: "unreachable" };

    const secret = newSigningSecret();
    const url = seal(input.url);
    const sealed = seal(secret);
    const row = await prisma.outboundWebhook.create({
        data: {
            userId,
            name: input.name,
            urlHint: maskWebhookUrl(input.url),
            encryptedUrl: url.ciphertext,
            urlNonce: url.nonce,
            urlKeyId: url.keyId,
            encryptedSecret: sealed.ciphertext,
            secretNonce: sealed.nonce,
            secretKeyId: sealed.keyId,
            events: input.events
        },
        select: HOOK_FIELDS
    });
    return { hook: toView(row), secret };
}

/** Change which events an endpoint is sent. */
export async function setOutboundHookEvents(
    userId: string,
    id: string,
    events: string[]
): Promise<boolean> {
    const result = await prisma.outboundWebhook.updateMany({
        where: { id, userId },
        data: { events }
    });
    return result.count > 0;
}

/** Switch an endpoint on or off. Switching it on starts its failure count over. */
export async function setOutboundHookEnabled(
    userId: string,
    id: string,
    enabled: boolean
): Promise<boolean> {
    const result = await prisma.outboundWebhook.updateMany({
        where: { id, userId },
        data: enabled ? { enabled, consecutiveFailures: 0, disabledReason: null } : { enabled }
    });
    return result.count > 0;
}

/** Replace the signing secret. The new one is returned here and never again. */
export async function rotateOutboundHookSecret(userId: string, id: string): Promise<string | null> {
    return replaceSecret({ id, userId });
}

async function replaceSecret(
    where: { id: string; userId: string } | { id: string; subject: string }
): Promise<string | null> {
    const secret = newSigningSecret();
    const sealed = seal(secret);
    const result = await prisma.outboundWebhook.updateMany({
        where,
        data: {
            encryptedSecret: sealed.ciphertext,
            secretNonce: sealed.nonce,
            secretKeyId: sealed.keyId
        }
    });
    return result.count > 0 ? secret : null;
}

/**
 * Replace an endpoint's extra headers and sign-in. A secret the page left out
 * keeps the stored one, which is only ever decrypted here and in the sender.
 */
export async function setOutboundHookRequest(
    userId: string,
    id: string,
    input: WebhookRequestInput
): Promise<{ hook: OutboundHookView } | { error: HookRefusal }> {
    const row = await prisma.outboundWebhook.findFirst({
        where: { id, userId },
        select: { encryptedRequest: true, requestNonce: true, requestKeyId: true }
    });
    if (!row) return { error: "notFound" };
    let stored: request.RequestSecrets = { headers: {} };
    if (row.encryptedRequest && row.requestNonce) {
        try {
            stored = request.readSecrets(
                open(row.encryptedRequest, row.requestNonce, row.requestKeyId)
            );
        } catch {
            // Unreadable under this key: every secret has to be typed again.
        }
    }
    const merged = request.mergeRequest(input, stored);
    if ("error" in merged) return { error: merged.error };
    const hasSecrets =
        merged.secrets.token !== undefined ||
        merged.secrets.password !== undefined ||
        merged.secrets.value !== undefined ||
        Object.keys(merged.secrets.headers).length > 0;
    const sealed = hasSecrets ? seal(JSON.stringify(merged.secrets)) : null;
    const result = await prisma.outboundWebhook.updateMany({
        where: { id, userId },
        data: {
            requestConfig: merged.config as unknown as object,
            encryptedRequest: sealed?.ciphertext ?? null,
            requestNonce: sealed?.nonce ?? null,
            requestKeyId: sealed?.keyId ?? null
        }
    });
    if (result.count === 0) return { error: "notFound" };
    const saved = await prisma.outboundWebhook.findFirst({
        where: { id, userId },
        select: HOOK_FIELDS
    });
    return saved ? { hook: toView(saved) } : { error: "notFound" };
}

/** Remove an endpoint and its log. */
export async function deleteOutboundHook(userId: string, id: string): Promise<boolean> {
    const result = await prisma.outboundWebhook.deleteMany({ where: { id, userId } });
    return result.count > 0;
}

/** One page of an endpoint's log, newest first. The cursor is the last row's id. */
export async function listOutboundDeliveries(
    userId: string,
    webhookId: string,
    cursor: string | null,
    limit = 20
): Promise<DeliveryPage> {
    const take = Math.min(Math.max(limit, 1), 50);
    const rows = await prisma.outboundWebhookDelivery.findMany({
        where: { webhookId, webhook: { userId } },
        orderBy: { id: "desc" },
        take: take + 1,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
        select: DELIVERY_FIELDS
    });
    const more = rows.length > take;
    const items = (more ? rows.slice(0, take) : rows).map(toDeliveryView);
    return { items, nextCursor: more ? (items[items.length - 1]?.id ?? null) : null };
}

/** Whether the account may still have its endpoints posted to: the permission
 *  the Webhooks screen asks for, or an administrator. */
async function ownerMayUse(userId: string): Promise<boolean> {
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { isAdmin: true } });
    if (!user) return false;
    return user.isAdmin || (await userHasPermission(userId, "automations.use"));
}

/**
 * Queue an alert for every endpoint of the account that asked for its event,
 * then try each one straight away. Never throws at the caller.
 */
export async function queueOutboundHooks(userId: string, payload: OutboundPayload): Promise<void> {
    const hooks = await prisma.outboundWebhook.findMany({
        where: { userId, enabled: true, events: { has: payload.event } },
        take: MAX_OUTBOUND_WEBHOOKS,
        select: { id: true }
    });
    if (hooks.length === 0 || !(await ownerMayUse(userId))) return;
    const body = JSON.stringify(payload);
    const now = new Date();
    const rows = await Promise.all(
        hooks.map((hook) =>
            prisma.outboundWebhookDelivery.create({
                data: {
                    webhookId: hook.id,
                    event: payload.event,
                    payload: body,
                    nextAttemptAt: now
                },
                select: { id: true }
            })
        )
    );
    await Promise.allSettled(rows.map((row) => attemptDelivery(row.id)));
}

/** Endpoints read at once when an app's event is sent. */
const HOOK_PAGE = 200;

/** Whether any endpoint is sent this app event. */
export async function anyHookFor(name: string): Promise<boolean> {
    const found = await prisma.outboundWebhook.findFirst({
        where: { enabled: true, events: { has: hookEventId(name) } },
        select: { id: true }
    });
    return found !== null;
}

/**
 * Queue one thing an app reported for every endpoint that asked for it and whose
 * owner may see what it is about. The rows are written before this returns, once per
 * `key`; the sending goes on by itself, and the background pass sends what it leaves.
 */
export async function queueAppEventHooks(
    name: string,
    data: Record<string, unknown>,
    options: {
        readonly key: string;
        readonly mayReceive: (owner: { id: string; isAdmin: boolean }) => Promise<boolean>;
    }
): Promise<number> {
    const event = hookEventId(name);
    const body = JSON.stringify({ event: name, at: new Date().toISOString(), data });
    const decided = new Map<string, Promise<boolean>>();
    const mayBeSent = (owner: { id: string; isAdmin: boolean }): Promise<boolean> => {
        const known = decided.get(owner.id);
        if (known) return known;
        const answer = (async () =>
            (owner.isAdmin || (await userHasPermission(owner.id, "automations.use"))) &&
            (await options.mayReceive(owner)))().catch(() => false);
        decided.set(owner.id, answer);
        return answer;
    };
    const queued: string[] = [];
    let cursor: string | undefined;
    for (;;) {
        const page = await prisma.outboundWebhook.findMany({
            where: {
                enabled: true,
                events: { has: event },
                user: { bannedAt: null, disabledAt: null }
            },
            orderBy: { id: "asc" },
            take: HOOK_PAGE,
            ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
            select: { id: true, user: { select: { id: true, isAdmin: true } } }
        });
        // The filter on `user` already leaves out hooks that belong to no person.
        const allowed = await Promise.all(
            page.map((hook) => (hook.user ? mayBeSent(hook.user) : false))
        );
        const rows = page.filter((_, index) => allowed[index]);
        if (rows.length > 0) {
            const now = new Date();
            const made = await prisma.outboundWebhookDelivery.createManyAndReturn({
                data: rows.map((hook) => ({
                    webhookId: hook.id,
                    event,
                    payload: body,
                    nextAttemptAt: now,
                    dedupeKey: `${name}:${options.key}`
                })),
                skipDuplicates: true,
                select: { id: true }
            });
            queued.push(...made.map((row) => row.id));
        }
        cursor = page.at(-1)?.id;
        if (page.length < HOOK_PAGE) break;
    }
    void sendAll(queued);
    return queued.length;
}

/** Try each delivery now, a few at a time: one slow endpoint must not hold up everybody else's. */
async function sendAll(ids: readonly string[], now?: Date): Promise<void> {
    let next = 0;
    const worker = async (): Promise<void> => {
        while (next < ids.length) await attemptDelivery(ids[next++]!, { now }).catch(() => null);
    };
    await Promise.all(Array.from({ length: Math.min(5, ids.length) }, worker));
}

/** Post one body, signed. Only a 2xx counts; a redirect is never followed. */
async function post(
    url: string,
    secret: string,
    deliveryId: string,
    event: string,
    body: string,
    extra: Record<string, string>
): Promise<
    { ok: true; status: number } | { ok: false; status: number | null; error: DeliveryErrorCode }
> {
    const timestamp = Math.floor(Date.now() / 1000);
    // A receiver may name its own User-Agent; nothing else of Polaris's yields.
    const agent: Record<string, string> = Object.keys(extra).some(
        (name) => name.toLowerCase() === "user-agent"
    )
        ? {}
        : { "User-Agent": "Polaris-Webhooks/1" };
    try {
        const response = await configuredRequest(
            url,
            {
                method: "POST",
                headers: {
                    ...extra,
                    ...agent,
                    "Content-Type": "application/json",
                    "X-Polaris-Event": hookAppEvent(event) ?? event,
                    "X-Polaris-Delivery": deliveryId,
                    "X-Polaris-Timestamp": String(timestamp),
                    "X-Polaris-Signature": signPayload(secret, timestamp, body)
                },
                body,
                timeoutMs: SEND_TIMEOUT_MS
            },
            { allowPrivate: false }
        );
        // The body is never read: it is somebody else's text and nothing here
        // shows it. Released so the socket goes back to the pool.
        await response.body?.cancel().catch(() => {});
        if (response.status >= 200 && response.status < 300)
            return { ok: true, status: response.status };
        if (response.status >= 300 && response.status < 400) {
            return { ok: false, status: response.status, error: "redirect" };
        }
        return { ok: false, status: response.status, error: "http" };
    } catch (error) {
        if (error instanceof RefusedAddressError)
            return { ok: false, status: null, error: "refused" };
        const name = (error as { name?: string } | null)?.name;
        if (name === "TimeoutError" || name === "AbortError")
            return { ok: false, status: null, error: "timeout" };
        return { ok: false, status: null, error: "network" };
    }
}

/**
 * Claim one due row and send it. Returns the row's status afterwards, or null
 * when another runner holds it or it is not due.
 *
 * `final` sends it once with no retries and leaves the endpoint's failure count
 * alone: a test is somebody checking their endpoint, not a delivery it missed.
 */
export async function attemptDelivery(
    deliveryId: string,
    options: { final?: boolean; now?: Date } = {}
): Promise<"sent" | "pending" | "failed" | null> {
    const now = options.now ?? new Date();
    const later = () => Math.max(now.getTime(), Date.now());
    const row = await prisma.outboundWebhookDelivery.findUnique({
        where: { id: deliveryId },
        select: {
            id: true,
            event: true,
            payload: true,
            status: true,
            attempts: true,
            nextAttemptAt: true,
            webhook: {
                select: {
                    id: true,
                    userId: true,
                    subject: true,
                    name: true,
                    enabled: true,
                    encryptedUrl: true,
                    urlNonce: true,
                    urlKeyId: true,
                    encryptedSecret: true,
                    secretNonce: true,
                    secretKeyId: true,
                    requestConfig: true,
                    encryptedRequest: true,
                    requestNonce: true,
                    requestKeyId: true
                }
            }
        }
    });
    if (!row || row.status !== "pending" || !row.nextAttemptAt || row.nextAttemptAt > now)
        return null;

    // The claim: only the runner whose update matched sends it.
    const claimed = await prisma.outboundWebhookDelivery.updateMany({
        where: {
            id: row.id,
            status: "pending",
            attempts: row.attempts,
            nextAttemptAt: { lte: now }
        },
        data: { attempts: { increment: 1 }, nextAttemptAt: new Date(later() + CLAIM_MS) }
    });
    if (claimed.count !== 1) return null;
    const attempts = row.attempts + 1;

    const hook = row.webhook;
    if (!hook.enabled && !options.final) {
        // Switched off while it waited: it is not sent, and not counted against it.
        await prisma.outboundWebhookDelivery.update({
            where: { id: row.id },
            data: { status: "failed", nextAttemptAt: null, error: "disabled" }
        });
        return "failed";
    }

    let url: string;
    let secret: string;
    let extra: Record<string, string>;
    try {
        url = open(hook.encryptedUrl, hook.urlNonce, hook.urlKeyId);
        secret = open(hook.encryptedSecret, hook.secretNonce, hook.secretKeyId);
        const secrets =
            hook.encryptedRequest && hook.requestNonce
                ? request.readSecrets(
                      open(hook.encryptedRequest, hook.requestNonce, hook.requestKeyId)
                  )
                : { headers: {} };
        extra = request.requestHeaders(request.readConfig(hook.requestConfig), secrets);
    } catch {
        await prisma.outboundWebhookDelivery.update({
            where: { id: row.id },
            data: { status: "failed", nextAttemptAt: null, error: "unreadable" }
        });
        return "failed";
    }

    const started = Date.now();
    const result = await post(url, secret, row.id, row.event, row.payload, extra);
    const durationMs = Date.now() - started;

    if (result.ok) {
        await prisma.outboundWebhookDelivery.update({
            where: { id: row.id },
            data: {
                status: "sent",
                nextAttemptAt: null,
                responseStatus: result.status,
                error: null,
                durationMs,
                deliveredAt: new Date()
            }
        });
        if (!options.final) {
            await prisma.outboundWebhook.updateMany({
                where: { id: hook.id },
                data: { consecutiveFailures: 0, lastDeliveryAt: new Date() }
            });
        }
        return "sent";
    }

    const retryIn = options.final ? undefined : RETRY_DELAYS_MS[attempts - 1];
    if (retryIn !== undefined) {
        await prisma.outboundWebhookDelivery.update({
            where: { id: row.id },
            data: {
                nextAttemptAt: new Date(later() + retryIn),
                responseStatus: result.status,
                error: result.error,
                durationMs
            }
        });
        return "pending";
    }

    await prisma.outboundWebhookDelivery.update({
        where: { id: row.id },
        data: {
            status: "failed",
            nextAttemptAt: null,
            responseStatus: result.status,
            error: result.error,
            durationMs
        }
    });
    if (!options.final) await countFailure(hook);
    return "failed";
}

/** Where a "switched off" notice opens: the webhook list with that hook marked. */
export function disabledWebhookHref(hookId: string): string {
    return `/automations/webhooks?webhook=${encodeURIComponent(hookId)}`;
}

const PROJECT_SUBJECT = "deploy.project:";

/** The `subject` of a project's own endpoints. */
export function projectSubject(projectId: string): string {
    return `${PROJECT_SUBJECT}${projectId}`;
}

function projectOfSubject(subject: string | null): string | null {
    return subject?.startsWith(PROJECT_SUBJECT) ? subject.slice(PROJECT_SUBJECT.length) : null;
}

/** Turns the project's own row off with it, and answers who to tell. */
async function switchOffForProject(projectId: string, hookId: string): Promise<string | null> {
    await prisma.projectWebhook.updateMany({
        where: { id: hookId, projectId },
        data: { enabled: false }
    });
    const project = await prisma.project.findUnique({
        where: { id: projectId },
        select: { ownerId: true }
    });
    return project?.ownerId ?? null;
}

/** One more delivery ran out of attempts. The fifth in a row switches it off. */
async function countFailure(hook: {
    id: string;
    userId: string | null;
    subject: string | null;
    name: string;
}): Promise<void> {
    const { id: hookId, name } = hook;
    const updated = await prisma.outboundWebhook.update({
        where: { id: hookId },
        data: { consecutiveFailures: { increment: 1 } },
        select: { consecutiveFailures: true }
    });
    if (updated.consecutiveFailures < DISABLE_AFTER_FAILURES) return;
    // Conditional, so only one runner switches it off and only one tells the owner.
    const switched = await prisma.outboundWebhook.updateMany({
        where: { id: hookId, enabled: true },
        data: { enabled: false, disabledReason: "failures" }
    });
    if (switched.count !== 1) return;
    try {
        // A project's endpoint is its owner's to hear about. A page's own belongs to
        // nobody: its screen shows it switched off.
        const projectId = projectOfSubject(hook.subject);
        const userId = projectId ? await switchOffForProject(projectId, hookId) : hook.userId;
        if (!userId) return;
        // Loaded here: dispatch queues these hooks, so a static import is a cycle.
        const [{ notify }, { wordsFor }] = await Promise.all([
            import("./dispatch"),
            import("./notice-words")
        ]);
        const t = await wordsFor(userId, "notices");
        await notify({
            userId,
            event: "webhook.disabled",
            title: t("webhooks.disabledTitle", { name }),
            body: t("webhooks.disabledBody"),
            // The list with this hook marked: its switch and delivery log are on its row.
            href: projectId
                ? `/apps/deploy/${projectId}/settings/webhooks`
                : disabledWebhookHref(hookId),
            metadata: { webhookId: hookId }
        });
    } catch (error) {
        console.error("polaris: could not announce a switched-off webhook:", error);
    }
}

/** Send a sample event to one endpoint now, once. */
export async function testOutboundHook(
    userId: string,
    id: string,
    sample: Omit<OutboundPayload, "event" | "at">
): Promise<{ status: "sent" | "failed"; delivery: OutboundDeliveryView } | { error: HookRefusal }> {
    if (!(await allowed(userId, "test"))) return { error: "rateLimited" };
    const hook = await prisma.outboundWebhook.findFirst({
        where: { id, userId },
        select: { id: true }
    });
    if (!hook) return { error: "notFound" };
    const body = JSON.stringify({ event: "test", ...sample, at: new Date().toISOString() });
    return sendOnce(hook.id, "test", body);
}

/** Send a logged delivery again, as a new row with the same body. */
export async function redeliverOutbound(
    userId: string,
    deliveryId: string
): Promise<{ status: "sent" | "failed"; delivery: OutboundDeliveryView } | { error: HookRefusal }> {
    if (!(await allowed(userId, "redeliver"))) return { error: "rateLimited" };
    const original = await prisma.outboundWebhookDelivery.findFirst({
        where: { id: deliveryId, webhook: { userId } },
        select: { webhookId: true, event: true, payload: true }
    });
    if (!original) return { error: "notFound" };
    return sendOnce(original.webhookId, original.event, original.payload);
}

async function sendOnce(
    webhookId: string,
    event: string,
    body: string
): Promise<{ status: "sent" | "failed"; delivery: OutboundDeliveryView }> {
    const now = new Date();
    const row = await prisma.outboundWebhookDelivery.create({
        data: { webhookId, event, payload: body, nextAttemptAt: now },
        select: { id: true }
    });
    const status = await attemptDelivery(row.id, { final: true, now });
    const saved = await prisma.outboundWebhookDelivery.findUniqueOrThrow({
        where: { id: row.id },
        select: DELIVERY_FIELDS
    });
    return { status: status === "sent" ? "sent" : "failed", delivery: toDeliveryView(saved) };
}

/**
 * The background pass: send what is due, then drop log rows past retention.
 * Run under a lease, but safe without one - every row is claimed on its own.
 */
export async function runOutboundHooks(
    now: Date = new Date()
): Promise<{ attempted: number; pruned: number }> {
    const due = await prisma.outboundWebhookDelivery.findMany({
        where: { status: "pending", nextAttemptAt: { lte: now } },
        orderBy: { nextAttemptAt: "asc" },
        take: PASS_LIMIT,
        select: { id: true }
    });
    await sendAll(
        due.map((row) => row.id),
        now
    );

    const pruned = await prisma.outboundWebhookDelivery.deleteMany({
        where: { createdAt: { lt: new Date(now.getTime() - LOG_RETENTION_MS) } }
    });
    return { attempted: due.length, pruned: pruned.count };
}

/*
 * The same hooks for a thing rather than a person ("deploy.project:<id>"): signed,
 * retried and logged exactly as a person's are. Whoever calls these has already
 * decided the caller may manage that thing.
 */

export async function listSubjectHooks(subject: string): Promise<OutboundHookView[]> {
    const rows = await prisma.outboundWebhook.findMany({
        where: { subject },
        orderBy: { createdAt: "asc" },
        take: MAX_OUTBOUND_WEBHOOKS,
        select: HOOK_FIELDS
    });
    return rows.map(toView);
}

export async function createSubjectHook(
    subject: string,
    actorId: string,
    /** `secret`: one the receiver already holds, instead of a new one. */
    input: { name: string; url: string; secret?: string }
): Promise<{ hook: OutboundHookView; secret: string } | { error: HookRefusal }> {
    if (!(await allowed(actorId, "create"))) return { error: "rateLimited" };
    const count = await prisma.outboundWebhook.count({ where: { subject } });
    if (count >= MAX_OUTBOUND_WEBHOOKS) return { error: "limit" };
    if (!(await addressAllowed(input.url))) return { error: "unreachable" };
    const secret = input.secret ?? newSigningSecret();
    const url = seal(input.url);
    const sealed = seal(secret);
    const row = await prisma.outboundWebhook.create({
        data: {
            subject,
            name: input.name,
            urlHint: maskWebhookUrl(input.url),
            encryptedUrl: url.ciphertext,
            urlNonce: url.nonce,
            urlKeyId: url.keyId,
            encryptedSecret: sealed.ciphertext,
            secretNonce: sealed.nonce,
            secretKeyId: sealed.keyId,
            events: []
        },
        select: HOOK_FIELDS
    });
    return { hook: toView(row), secret };
}

/**
 * Gives a hook kept elsewhere (a project's raw JSON endpoint) its signed half,
 * under the same id. Safe to repeat: one already there is left as it is, and the
 * secret is only answered by the call that made it.
 */
export async function adoptSubjectHook(
    subject: string,
    hook: { id: string; name: string; url: string; enabled: boolean }
): Promise<string | null> {
    const secret = newSigningSecret();
    const url = seal(hook.url);
    const sealed = seal(secret);
    const made = await prisma.outboundWebhook.createMany({
        data: [
            {
                id: hook.id,
                subject,
                name: hook.name,
                urlHint: maskWebhookUrl(hook.url),
                encryptedUrl: url.ciphertext,
                urlNonce: url.nonce,
                urlKeyId: url.keyId,
                encryptedSecret: sealed.ciphertext,
                secretNonce: sealed.nonce,
                secretKeyId: sealed.keyId,
                events: [],
                enabled: hook.enabled
            }
        ],
        skipDuplicates: true
    });
    return made.count === 1 ? secret : null;
}

/** A new signing secret for a thing's hook, answered here and never again. */
export async function rotateSubjectHookSecret(subject: string, id: string): Promise<string | null> {
    return replaceSecret({ id, subject });
}

/** Send one of a thing's logged deliveries again, as a new row with the same body. */
export async function redeliverSubject(
    subject: string,
    actorId: string,
    deliveryId: string
): Promise<{ status: "sent" | "failed"; delivery: OutboundDeliveryView } | { error: HookRefusal }> {
    if (!(await allowed(actorId, "redeliver"))) return { error: "rateLimited" };
    const original = await prisma.outboundWebhookDelivery.findFirst({
        where: { id: deliveryId, webhook: { subject } },
        select: { webhookId: true, event: true, payload: true }
    });
    if (!original) return { error: "notFound" };
    return sendOnce(original.webhookId, original.event, original.payload);
}

/**
 * Sends one body to one hook of a thing. With a `key`, the same thing reported
 * twice is one delivery. `once` is a test: no retries, not counted against it.
 */
export async function sendToSubjectHook(
    subject: string,
    id: string,
    event: string,
    body: unknown,
    options: { key?: string; once?: boolean } = {}
): Promise<Pick<OutboundDeliveryView, "status" | "error" | "responseStatus"> | null> {
    const hook = await prisma.outboundWebhook.findFirst({
        where: { id, subject },
        select: { id: true }
    });
    if (!hook) return null;
    const payload = JSON.stringify(body);
    if (options.once) return (await sendOnce(hook.id, event, payload)).delivery;
    const [row] = await prisma.outboundWebhookDelivery.createManyAndReturn({
        data: [
            {
                webhookId: hook.id,
                event,
                payload,
                nextAttemptAt: new Date(),
                dedupeKey: options.key ?? null
            }
        ],
        skipDuplicates: true,
        select: { id: true }
    });
    if (!row) return { status: "sent", error: null, responseStatus: null };
    await attemptDelivery(row.id);
    return toDeliveryView(
        await prisma.outboundWebhookDelivery.findUniqueOrThrow({
            where: { id: row.id },
            select: DELIVERY_FIELDS
        })
    );
}

/** Where a thing's only hook posts to, for the screen that edits it. */
export async function subjectHookUrl(subject: string): Promise<string | null> {
    const row = await prisma.outboundWebhook.findFirst({
        where: { subject },
        select: { encryptedUrl: true, urlNonce: true, urlKeyId: true }
    });
    return row && open(row.encryptedUrl, row.urlNonce, row.urlKeyId);
}

export interface SubjectHookState {
    enabled: boolean;
    /** Off because Polaris gave up on it, rather than because somebody said so. */
    switchedOff: boolean;
    last: OutboundDeliveryView | null;
}

/** Whether each of a thing's hooks is on, and how its last delivery went. */
export async function subjectHookStates(subject: string): Promise<Map<string, SubjectHookState>> {
    const rows = await prisma.outboundWebhook.findMany({
        where: { subject },
        select: {
            id: true,
            enabled: true,
            disabledReason: true,
            deliveries: { orderBy: { id: "desc" }, take: 1, select: DELIVERY_FIELDS }
        }
    });
    return new Map(
        rows.map((row) => [
            row.id,
            {
                enabled: row.enabled,
                switchedOff: !row.enabled && row.disabledReason !== null,
                last: row.deliveries[0] ? toDeliveryView(row.deliveries[0]) : null
            }
        ])
    );
}

export async function setSubjectHookEnabled(
    subject: string,
    id: string,
    enabled: boolean
): Promise<boolean> {
    const result = await prisma.outboundWebhook.updateMany({
        where: { id, subject },
        data: enabled ? { enabled, consecutiveFailures: 0, disabledReason: null } : { enabled }
    });
    return result.count > 0;
}

export async function deleteSubjectHook(subject: string, id: string): Promise<boolean> {
    const result = await prisma.outboundWebhook.deleteMany({ where: { id, subject } });
    return result.count > 0;
}

/** Every hook of a thing that no longer exists. */
export async function dropSubjectHooks(subject: string): Promise<void> {
    await prisma.outboundWebhook.deleteMany({ where: { subject } });
}

export async function listSubjectDeliveries(
    subject: string,
    webhookId: string,
    cursor: string | null,
    limit = 20
): Promise<DeliveryPage> {
    const take = Math.min(Math.max(limit, 1), 50);
    const rows = await prisma.outboundWebhookDelivery.findMany({
        where: { webhookId, webhook: { subject } },
        orderBy: { id: "desc" },
        take: take + 1,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
        select: DELIVERY_FIELDS
    });
    const more = rows.length > take;
    const items = (more ? rows.slice(0, take) : rows).map(toDeliveryView);
    return { items, nextCursor: more ? (items[items.length - 1]?.id ?? null) : null };
}

export async function testSubjectHook(
    subject: string,
    actorId: string,
    id: string
): Promise<{ status: "sent" | "failed" } | { error: HookRefusal }> {
    if (!(await allowed(actorId, "test"))) return { error: "rateLimited" };
    const hook = await prisma.outboundWebhook.findFirst({
        where: { id, subject },
        select: { id: true }
    });
    if (!hook) return { error: "notFound" };
    const body = JSON.stringify({ event: "test", at: new Date().toISOString(), data: {} });
    const sent = await sendOnce(hook.id, "test", body);
    return { status: sent.status };
}

/** Queues one event for every hook of a thing, once per `key`, and sends it. */
export async function queueSubjectEvent(
    subject: string,
    event: string,
    key: string,
    data: Record<string, unknown>
): Promise<number> {
    const hooks = await prisma.outboundWebhook.findMany({
        where: { subject, enabled: true },
        take: MAX_OUTBOUND_WEBHOOKS,
        select: { id: true }
    });
    if (hooks.length === 0) return 0;
    const now = new Date();
    const made = await prisma.outboundWebhookDelivery.createManyAndReturn({
        data: hooks.map((hook) => ({
            webhookId: hook.id,
            event,
            payload: JSON.stringify({ event, at: now.toISOString(), data }),
            nextAttemptAt: now,
            dedupeKey: key
        })),
        skipDuplicates: true,
        select: { id: true }
    });
    void sendAll(made.map((row) => row.id));
    return made.length;
}
