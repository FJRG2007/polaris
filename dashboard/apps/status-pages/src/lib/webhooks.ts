/**
 * A page's outgoing webhooks. An event is written as one delivery per webhook
 * that asked for it, sent behind the request and retried with a growing wait.
 * Each POST is signed: `x-polaris-signature: sha256=<hmac of the body>`.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { host } from "@polaris/app-host";
import { publicStatusPage } from "./public";
import { createHmac, randomBytes } from "node:crypto";
import {
    HOOK_ATTEMPTS,
    retryDelayMs,
    type HookEvent,
    type WebhookInput
} from "../model/hooks";

const BATCH = 100;
const KEEP_MS = 7 * 24 * 60 * 60_000;

export function sign(secret: string, body: string): string {
    return `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
}

/** Queues an event. Never throws: what it reports on is already saved. */
export async function emit(pageId: string, event: HookEvent, data: object): Promise<void> {
    try {
        const hooks = await prisma.statusWebhook.findMany({
            where: { pageId, events: { has: event } },
            select: { id: true }
        });
        if (hooks.length === 0) return;
        const body = JSON.stringify({ event, pageId, at: new Date().toISOString(), data });
        await prisma.statusHookDelivery.createMany({
            data: hooks.map((hook) => ({ webhookId: hook.id, body }))
        });
        void deliverHooks().catch((caught: unknown) =>
            console.error("polaris: status webhooks not delivered:", caught)
        );
    } catch (caught) {
        console.error("polaris: a status webhook was not queued:", caught);
    }
}

async function post(url: string, secret: string, body: string): Promise<string> {
    try {
        const answer = await host.safeFetch.configuredRequest(
            url,
            {
                method: "POST",
                headers: {
                    "content-type": "application/json",
                    "x-polaris-signature": sign(secret, body)
                },
                body,
                timeoutMs: 10_000
            },
            // Anybody who edits a page can set this: it never reaches inside the
            // network, and a redirect is not followed.
            { allowPrivate: false }
        );
        await answer.body?.cancel();
        return answer.ok ? "" : `HTTP ${answer.status}`;
    } catch (caught) {
        return (caught as Error).message.slice(0, 200);
    }
}

/** Sends what is due. A delivery is claimed by moving its next try ahead, so
 *  two passes never send it at once. */
export async function deliverHooks(now = new Date()): Promise<void> {
    const due = await prisma.statusHookDelivery.findMany({
        where: { doneAt: null, nextAt: { lte: now } },
        orderBy: { nextAt: "asc" },
        take: BATCH,
        select: {
            id: true,
            body: true,
            attempts: true,
            nextAt: true,
            webhook: { select: { id: true, url: true, secret: true } }
        }
    });
    await Promise.allSettled(
        due.map(async (delivery) => {
            const attempts = delivery.attempts + 1;
            const claimed = await prisma.statusHookDelivery.updateMany({
                where: { id: delivery.id, nextAt: delivery.nextAt, doneAt: null },
                data: { attempts, nextAt: new Date(now.getTime() + retryDelayMs(attempts)) }
            });
            if (claimed.count !== 1) return;
            const { webhook } = delivery;
            const error = await post(webhook.url, webhook.secret, delivery.body);
            if (!error || attempts >= HOOK_ATTEMPTS) {
                await prisma.statusHookDelivery.updateMany({
                    where: { id: delivery.id },
                    data: { doneAt: new Date() }
                });
            }
            await prisma.statusWebhook.updateMany({
                where: { id: webhook.id },
                data: { lastError: error, lastSentAt: new Date() }
            });
        })
    );
}

/**
 * Says when a component's public state changed, for pages with a webhook that
 * asked. The first reading of a component only records it.
 */
export async function watchStates(): Promise<void> {
    const pages = await prisma.statusPage.findMany({
        where: { webhooks: { some: { events: { has: "component.status_changed" } } } },
        select: { id: true, slug: true, components: { select: { id: true, lastState: true } } }
    });
    for (const page of pages) {
        const view = await publicStatusPage(page.slug, new Date(), { includeUnpublished: true });
        if (!view) continue;
        const before = new Map(page.components.map((entry) => [entry.id, entry.lastState]));
        for (const component of view.components) {
            const previous = before.get(component.id);
            if (previous === component.state) continue;
            await prisma.statusComponent.updateMany({
                where: { id: component.id },
                data: { lastState: component.state }
            });
            if (!previous) continue;
            await emit(page.id, "component.status_changed", {
                componentId: component.id,
                name: component.name,
                from: previous,
                to: component.state
            });
        }
    }
}

export async function runHooks(): Promise<void> {
    await watchStates();
    await deliverHooks();
    await prisma.statusHookDelivery.deleteMany({
        where: { doneAt: { lt: new Date(Date.now() - KEEP_MS) } }
    });
}

export interface WebhookRow {
    readonly id: string;
    readonly url: string;
    readonly secret: string;
    readonly events: readonly string[];
    readonly lastError: string;
    readonly lastSentAt: string | null;
}

export async function listWebhooks(pageId: string): Promise<WebhookRow[]> {
    const rows = await prisma.statusWebhook.findMany({
        where: { pageId },
        orderBy: { createdAt: "asc" },
        take: 50,
        select: {
            id: true,
            url: true,
            secret: true,
            events: true,
            lastError: true,
            lastSentAt: true
        }
    });
    return rows.map((row) => ({ ...row, lastSentAt: row.lastSentAt?.toISOString() ?? null }));
}

export async function addWebhook(input: WebhookInput): Promise<{ id: string }> {
    return prisma.statusWebhook.create({
        data: { ...input, secret: randomBytes(24).toString("base64url") },
        select: { id: true }
    });
}

export async function removeWebhook(pageId: string, id: string): Promise<void> {
    await prisma.statusWebhook.deleteMany({ where: { id, pageId } });
}
