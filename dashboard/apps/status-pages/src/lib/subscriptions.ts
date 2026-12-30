/**
 * Who follows a page. A visitor proves an address before any news is sent to
 * it (double opt-in), and every message carries the link that ends it. The
 * public form answers the same whether an address is already there or not.
 *
 * Server-only.
 */

import type { ImportedSubscriber } from "../model/subscriber-import";
import { emit } from "./webhooks";
import { prisma } from "@polaris/db";
import { host } from "@polaris/app-host";
import { randomBytes } from "node:crypto";
import { StatusRefusal } from "./outcome";
import { pageAddress, sendTo } from "./deliver";
import { statusCatalogs, statusLocale } from "../../messages";
import { SLUG_PATTERN } from "../model/schemas";
import type { PublicChannel } from "../model/subscriptions";

/** An unconfirmed sign-up is kept this long. */
export const UNCONFIRMED_MS = 48 * 60 * 60_000;

const HOUR = 60 * 60_000;
const LIMITS = { perCaller: 10, perDestination: 3, perPage: 200 } as const;

export const newToken = () => randomBytes(24).toString("base64url");

/** Which of these components the page really has. */
async function componentsOf(pageId: string, ids: readonly string[]): Promise<string[]> {
    if (ids.length === 0) return [];
    const rows = await prisma.statusComponent.findMany({
        where: { pageId, id: { in: [...ids] } },
        select: { id: true }
    });
    return rows.map((row) => row.id);
}

async function openPage(slug: string) {
    const page = SLUG_PATTERN.test(slug)
        ? await prisma.statusPage.findFirst({
              where: { slug, published: true, subscribersEnabled: true },
              select: { id: true, slug: true, title: true, customDomain: true }
          })
        : null;
    if (!page) throw new StatusRefusal("errors.pageGone");
    return page;
}

/** Signs an address or a webhook up and sends it the link that confirms it. */
export async function subscribe(
    input: {
        slug: string;
        channel: PublicChannel;
        destination: string;
        componentIds: readonly string[];
    },
    locale: string
): Promise<void> {
    const page = await openPage(input.slug);
    const ip = (await host.requestContext.clientIp()) ?? "unknown";
    for (const [key, limit] of [
        [`status.subscribe:ip:${ip}`, LIMITS.perCaller],
        [`status.subscribe:to:${input.destination}`, LIMITS.perDestination],
        [`status.subscribe:page:${page.id}`, LIMITS.perPage]
    ] as const) {
        const allowed = await host.rateLimitService.rateLimit(key, limit, HOUR);
        if (!allowed.ok) throw new StatusRefusal("errors.tooMany");
    }
    const where = {
        pageId_channel_destination: {
            pageId: page.id,
            channel: input.channel,
            destination: input.destination
        }
    };
    const wanted = await componentsOf(page.id, input.componentIds);
    const existing = await prisma.statusSubscriber.findUnique({
        where,
        select: { verifiedAt: true, token: true }
    });
    // A confirmed subscription is only changed from its own link: the form
    // proves nothing about who typed the address.
    const row = existing?.verifiedAt
        ? existing
        : await prisma.statusSubscriber.upsert({
              where,
              create: {
                  pageId: page.id,
                  channel: input.channel,
                  destination: input.destination,
                  componentIds: wanted,
                  token: newToken(),
                  locale
              },
              update: { componentIds: wanted, locale },
              select: { verifiedAt: true, token: true }
          });
    const t = statusCatalogs.translator(statusLocale(locale), "statusPages");
    const link = `${await pageAddress(page)}/subscription/${row.token}`;
    const subject = t(row.verifiedAt ? "notice.manageSubject" : "notice.confirmSubject", {
        page: page.title
    });
    const text = `${t(row.verifiedAt ? "notice.manageBody" : "notice.confirmBody", {
        page: page.title
    })}\n\n${link}`;
    const sent = await sendTo(
        { channel: input.channel, destination: input.destination },
        { subject, text, fields: { event: "subscription.confirm", page: page.title, url: link } }
    );
    if (!sent) throw new StatusRefusal("errors.notDelivered");
}

export interface SubscriptionView {
    readonly page: string;
    readonly channel: string;
    readonly destination: string;
    readonly confirmed: boolean;
    readonly componentIds: readonly string[];
    readonly components: readonly { readonly id: string; readonly name: string }[];
}

/** A webhook's path is its credential: the host alone says which one. */
function shownDestination(channel: string, destination: string): string {
    // A Slack app follows by channel id, which is no address.
    return channel === "email" || channel === "slackapp"
        ? destination
        : new URL(destination).hostname;
}

/** What the holder of a link sees. */
export async function subscriptionByToken(token: string): Promise<SubscriptionView | null> {
    const row = await prisma.statusSubscriber.findUnique({
        where: { token },
        select: {
            channel: true,
            destination: true,
            verifiedAt: true,
            componentIds: true,
            page: {
                select: {
                    title: true,
                    published: true,
                    components: {
                        orderBy: [{ position: "asc" }, { createdAt: "asc" }],
                        take: 100,
                        select: { id: true, name: true }
                    }
                }
            }
        }
    });
    if (!row || !row.page.published || row.channel === "user") return null;
    return {
        page: row.page.title,
        channel: row.channel,
        destination: shownDestination(row.channel, row.destination),
        confirmed: row.verifiedAt !== null,
        componentIds: row.componentIds,
        components: row.page.components
    };
}

/** Confirms a sign-up and keeps the components chosen on its page. */
export async function confirmSubscription(
    token: string,
    componentIds: readonly string[]
): Promise<void> {
    const row = await prisma.statusSubscriber.findUnique({
        where: { token },
        select: { pageId: true, verifiedAt: true, channel: true }
    });
    if (!row) throw new StatusRefusal("errors.subscriptionGone");
    // The channel only: an address is not a webhook's to hear.
    if (!row.verifiedAt) await emit(row.pageId, "subscriber.added", { channel: row.channel });
    await prisma.statusSubscriber.update({
        where: { token },
        data: {
            componentIds: await componentsOf(row.pageId, componentIds),
            verifiedAt: row.verifiedAt ?? new Date()
        }
    });
}

export async function unsubscribe(token: string): Promise<void> {
    const row = await prisma.statusSubscriber.findUnique({
        where: { token },
        select: { pageId: true, channel: true, verifiedAt: true }
    });
    if (row?.verifiedAt) await emit(row.pageId, "subscriber.removed", { channel: row.channel });
    await prisma.statusSubscriber.deleteMany({ where: { token } });
}

/** Whether this account follows the page. */
export async function follows(slug: string, userId: string): Promise<boolean> {
    const count = await prisma.statusSubscriber.count({
        where: { channel: "user", destination: userId, page: { slug } }
    });
    return count > 0;
}

/** An account follows from inside Polaris: nothing to confirm, and the news
 *  arrives as a notification. */
export async function setFollow(
    slug: string,
    userId: string,
    follow: boolean,
    locale: string
): Promise<void> {
    if (!follow) {
        await prisma.statusSubscriber.deleteMany({
            where: { channel: "user", destination: userId, page: { slug } }
        });
        return;
    }
    const page = await openPage(slug);
    await prisma.statusSubscriber.upsert({
        where: {
            pageId_channel_destination: { pageId: page.id, channel: "user", destination: userId }
        },
        create: {
            pageId: page.id,
            channel: "user",
            destination: userId,
            userId,
            componentIds: [],
            token: newToken(),
            locale,
            verifiedAt: new Date()
        },
        update: {}
    });
}

export interface SubscriberRow {
    readonly labels: readonly string[];
    readonly id: string;
    readonly channel: string;
    readonly destination: string;
    readonly confirmed: boolean;
    readonly components: number;
}

const PAGE_SIZE = 50;

/** A page of one status page's subscribers, newest first, for whoever edits it. */
export async function listSubscribers(
    pageId: string,
    cursor: string | null,
    label = ""
): Promise<{ items: SubscriberRow[]; next: string | null; total: number }> {
    const where = { pageId, ...(label ? { labels: { has: label } } : {}) };
    const [rows, total] = await Promise.all([
        prisma.statusSubscriber.findMany({
            where: { ...where, ...(cursor ? { id: { lt: cursor } } : {}) },
            orderBy: { id: "desc" },
            take: PAGE_SIZE + 1,
            select: {
                id: true,
                channel: true,
                destination: true,
                verifiedAt: true,
                componentIds: true,
                labels: true,
                user: { select: { name: true } }
            }
        }),
        prisma.statusSubscriber.count({ where })
    ]);
    const shown = rows.slice(0, PAGE_SIZE);
    return {
        total,
        next: rows.length > PAGE_SIZE ? (shown[shown.length - 1]?.id ?? null) : null,
        items: shown.map((row) => ({
            id: row.id,
            labels: row.labels ?? [],
            channel: row.channel,
            destination:
                row.channel === "user"
                    ? (row.user?.name ?? "")
                    : shownDestination(row.channel, row.destination),
            confirmed: row.verifiedAt !== null,
            components: row.componentIds.length
        }))
    };
}

/** An address the operator adds: they answer for its consent, so it is
 *  confirmed from the start. */
export async function addSubscriber(
    input: { pageId: string; channel: PublicChannel; destination: string },
    locale: string
): Promise<void> {
    await prisma.statusSubscriber.upsert({
        where: { pageId_channel_destination: input },
        create: { ...input, componentIds: [], token: newToken(), locale, verifiedAt: new Date() },
        update: { verifiedAt: new Date() }
    });
}

/** Adds the rows not on the page yet, already confirmed: whoever keeps the page
 *  brings a list they hold the consent for. */
export async function importSubscribers(
    pageId: string,
    rows: readonly ImportedSubscriber[],
    locale: string
): Promise<number> {
    const held = await prisma.statusSubscriber.findMany({
        where: { pageId, destination: { in: rows.map((row) => row.destination) } },
        select: { channel: true, destination: true }
    });
    const known = new Set(held.map((row) => `${row.channel} ${row.destination}`));
    const fresh = rows.filter((row) => !known.has(`${row.channel} ${row.destination}`));
    const { count } = await prisma.statusSubscriber.createMany({
        data: fresh.map((row) => ({
            ...row,
            pageId,
            componentIds: [],
            token: newToken(),
            locale,
            verifiedAt: new Date()
        }))
    });
    return count;
}

export async function labelSubscriber(pageId: string, id: string, labels: string[]): Promise<void> {
    await prisma.statusSubscriber.updateMany({ where: { id, pageId }, data: { labels } });
}

export async function removeSubscriber(pageId: string, id: string): Promise<void> {
    await prisma.statusSubscriber.deleteMany({ where: { id, pageId } });
}
