/**
 * Web Push: telling a phone or a laptop something with every Polaris tab closed.
 *
 * The instance signs what it sends with a VAPID key pair (RFC 8292). The pair is
 * made here the first time anything asks for it and kept in the database, so it
 * exists on every install with no setup and survives restarts and updates; a
 * key that changed would orphan every subscription made with the old one. The
 * private half never leaves the server.
 *
 * Nothing here throws at its caller: a push is one more way an alert reaches
 * somebody, and the alert already happened.
 */

import { z } from "zod";
import webpush from "web-push";
import { prisma } from "@polaris/db";
import { appBaseUrl } from "@/lib/domain-service";

const VAPID_KEY = "push.vapid";

const vapidSchema = z.object({ publicKey: z.string().min(1), privateKey: z.string().min(1) });

type Vapid = z.infer<typeof vapidSchema>;

let cached: Vapid | null = null;

function readVapid(value: string | undefined): Vapid | null {
    if (!value) return null;
    try {
        const parsed = vapidSchema.safeParse(JSON.parse(value));
        return parsed.success ? parsed.data : null;
    } catch {
        return null;
    }
}

/**
 * The instance's key pair, made on first use.
 *
 * Created with a plain insert on the unique key, so two requests racing on a
 * fresh install agree: the loser's insert fails and it reads the winner's pair.
 */
export async function vapidKeys(): Promise<Vapid> {
    if (cached) return cached;
    const stored = await prisma.setting.findUnique({ where: { key: VAPID_KEY } });
    const existing = readVapid(stored?.value);
    if (existing) return (cached = existing);
    const fresh = webpush.generateVAPIDKeys();
    try {
        await prisma.setting.create({
            data: { key: VAPID_KEY, value: JSON.stringify(fresh), scope: "global" }
        });
        return (cached = fresh);
    } catch {
        const winner = readVapid(
            (await prisma.setting.findUnique({ where: { key: VAPID_KEY } }))?.value
        );
        if (!winner) throw new Error("Could not store the push key pair");
        return (cached = winner);
    }
}

/** What a browser hands over when it subscribes, checked before it is kept. */
export const pushSubscriptionSchema = z.object({
    endpoint: z
        .string()
        .trim()
        .url()
        .max(2048)
        .refine((value) => value.startsWith("https://"), "The push address must be https"),
    keys: z.object({
        p256dh: z.string().trim().min(1).max(256),
        auth: z.string().trim().min(1).max(256)
    })
});

export type PushSubscriptionInput = z.infer<typeof pushSubscriptionSchema>;

/** Keep a device's subscription for this account. The endpoint is the device:
 *  signed in again under another account, it now belongs to that one. */
export async function savePushSubscription(
    userId: string,
    input: PushSubscriptionInput,
    userAgent: string
): Promise<void> {
    const agent = userAgent.slice(0, 200);
    await prisma.pushSubscription.upsert({
        where: { endpoint: input.endpoint },
        create: {
            userId,
            endpoint: input.endpoint,
            p256dh: input.keys.p256dh,
            auth: input.keys.auth,
            userAgent: agent
        },
        update: {
            userId,
            p256dh: input.keys.p256dh,
            auth: input.keys.auth,
            userAgent: agent,
            lastUsedAt: new Date()
        }
    });
}

/** Forget a device. Scoped to the account, so nobody can unsubscribe another. */
export async function removePushSubscription(userId: string, endpoint: string): Promise<void> {
    await prisma.pushSubscription.deleteMany({ where: { userId, endpoint } });
}

/** How many devices this account has subscribed. */
export async function pushDeviceCount(userId: string): Promise<number> {
    return prisma.pushSubscription.count({ where: { userId } });
}

/** One action button on a notification; the service worker knows each `action`. */
export interface PushAction {
    readonly action: string;
    readonly title: string;
    /** What a press posts, to this Polaris's own API only, with no tab open. */
    readonly request?: { readonly url: string; readonly body: unknown };
    /** In-app path a press opens instead, for a button with no request. */
    readonly href?: string;
}

/** What the service worker draws. Kept small: push services cap a payload at 4 KB. */
export interface PushPayload {
    readonly title: string;
    readonly body?: string | null;
    /** In-app path the notification opens. */
    readonly href?: string | null;
    /** Same tag replaces the earlier notification instead of stacking. */
    readonly tag?: string;
    readonly actions?: readonly PushAction[];
    readonly requireInteraction?: boolean;
    /** How many alerts wait for this person, for the installed app's icon. */
    readonly waiting?: number;
}

/** As much text as belongs in a notification. */
function clip(value: string, max: number): string {
    return value.length > max ? `${value.slice(0, max - 3)}...` : value;
}

/** The JSON the service worker receives, trimmed to fit a push. Pure. */
export function pushBody(payload: PushPayload): string {
    return JSON.stringify({
        title: clip(payload.title, 120),
        body: payload.body ? clip(payload.body, 300) : "",
        href: payload.href ?? "/",
        tag: payload.tag ?? null,
        actions: (payload.actions ?? []).slice(0, 3),
        requireInteraction: payload.requireInteraction === true,
        waiting: payload.waiting
    });
}

/**
 * The contact the push service is given with every send. Pure.
 *
 * It must be an https or mailto address, or the library refuses the send; an
 * install reached over plain http on its LAN gives its own host under https.
 * The service never opens it, it is only who to ask about this traffic.
 */
export function vapidSubject(base: string): string {
    try {
        const url = new URL(base);
        return `https://${url.host}`;
    } catch {
        return "https://localhost";
    }
}

/** Most a single account sends to at once; older devices beyond it are skipped. */
const MAX_DEVICES = 20;

/** The instance's public key, which a browser needs to subscribe (`applicationServerKey`). */
export async function vapidPublicKey(): Promise<string> {
    return (await vapidKeys()).publicKey;
}

/** One browser's subscription, as kept by whoever asked for the push. */
export interface PushTarget {
    readonly endpoint: string;
    readonly p256dh: string;
    readonly auth: string;
}

/**
 * Send one notification to each subscription given, signed with the
 * instance's key. Answers how many went out and the endpoints the push
 * service says are gone (404 or 410): the caller deletes those, since the
 * browser dropped them and sending to them again is wasted work forever.
 * For subscriptions an app keeps itself (a guest with no account); an
 * account's own devices go through `pushToUser`.
 */
export async function pushToSubscriptions(
    targets: readonly PushTarget[],
    payload: PushPayload
): Promise<{ sent: number; gone: string[] }> {
    const gone: string[] = [];
    let sent = 0;
    if (targets.length === 0) return { sent, gone };
    try {
        const [keys, base] = await Promise.all([vapidKeys(), appBaseUrl()]);
        const options = {
            vapidDetails: {
                subject: vapidSubject(base),
                publicKey: keys.publicKey,
                privateKey: keys.privateKey
            },
            TTL: 60 * 60,
            urgency: "high" as const,
            timeout: 10_000
        };
        const body = pushBody(payload);
        await Promise.allSettled(
            targets.slice(0, MAX_DEVICES).map(async (target) => {
                try {
                    await webpush.sendNotification(
                        {
                            endpoint: target.endpoint,
                            keys: { p256dh: target.p256dh, auth: target.auth }
                        },
                        body,
                        options
                    );
                    sent++;
                } catch (error) {
                    const status = (error as { statusCode?: number }).statusCode;
                    if (status === 404 || status === 410) gone.push(target.endpoint);
                    else console.error(`polaris: a push failed (${status ?? "no status"})`);
                }
            })
        );
    } catch (error) {
        console.error("polaris: push delivery failed:", error);
    }
    return { sent, gone };
}

/**
 * Send one notification to every device the account subscribed.
 *
 * A subscription the push service says is gone (404 or 410) is deleted: the
 * browser dropped it, and sending to it again is wasted work forever.
 */
export async function pushToUser(userId: string, payload: PushPayload): Promise<number> {
    try {
        const devices = await prisma.pushSubscription.findMany({
            where: { userId },
            orderBy: { lastUsedAt: "desc" },
            take: MAX_DEVICES,
            select: { endpoint: true, p256dh: true, auth: true }
        });
        if (devices.length === 0) return 0;
        // The same unread alerts the open app counts on its icon. A count that
        // cannot be read leaves the icon as it was rather than losing the push.
        const waiting = await prisma.notification
            .count({ where: { userId, readAt: null } })
            .catch(() => undefined);
        const { sent, gone } = await pushToSubscriptions(devices, { ...payload, waiting });
        if (gone.length > 0)
            await prisma.pushSubscription.deleteMany({ where: { userId, endpoint: { in: gone } } });
        return sent;
    } catch (error) {
        console.error("polaris: push delivery failed:", error);
        return 0;
    }
}
