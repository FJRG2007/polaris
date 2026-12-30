/**
 * Telling a page's subscribers. An announcement is written first and delivered
 * in batches behind the request, so posting an incident never waits on a
 * mailbox, and a restart carries on from the last batch served.
 *
 * Server-only.
 */

import { postToSlack, SLACK_CHANNEL } from "./slack";
import { prisma } from "@polaris/db";
import { host } from "@polaris/app-host";
import { pageAddress, sendTo } from "./deliver";
import { UNCONFIRMED_MS } from "./subscriptions";
import { statusCatalogs, statusLocale, type StatusKey } from "../../messages";
import { noticeBody, noticeSubject, wants, type PublicChannel } from "../model/subscriptions";

const BATCH = 100;
const CONCURRENCY = 8;
/** How long one pass holds a notice before another may take it over. */
const LEASE_MS = 5 * 60_000;
const KEEP_MS = 30 * 24 * 60 * 60_000;

export interface NoticeInput {
    readonly pageId: string;
    readonly kind: "incident" | "maintenance";
    readonly state: string;
    readonly title: string;
    readonly body: string;
    readonly componentIds: readonly string[];
}

/** Queues an announcement and starts delivering it. Never throws: what it
 *  reports on is already saved. */
export async function announce(input: NoticeInput): Promise<void> {
    try {
        await prisma.statusNotice.create({
            data: { ...input, componentIds: [...input.componentIds] }
        });
        void deliverNotices().catch((caught: unknown) =>
            console.error("polaris: status notices not delivered:", caught)
        );
    } catch (caught) {
        console.error("polaris: a status notice was not queued:", caught);
    }
}

/** Announces the windows that have just begun or ended, once each. */
async function announceWindows(now: Date): Promise<void> {
    for (const [mark, edge, state] of [
        ["startNotifiedAt", "startsAt", "started"],
        ["endNotifiedAt", "endsAt", "completed"]
    ] as const) {
        const windows = await prisma.statusMaintenance.findMany({
            where: { [mark]: null, [edge]: { lte: now } },
            take: BATCH,
            select: {
                id: true,
                pageId: true,
                title: true,
                body: true,
                componentIds: true,
                notify: true
            }
        });
        for (const window of windows) {
            const { count } = await prisma.statusMaintenance.updateMany({
                where: { id: window.id, [mark]: null },
                data: { [mark]: now }
            });
            if (count !== 1 || !window.notify) continue;
            await prisma.statusNotice.create({
                data: {
                    pageId: window.pageId,
                    kind: "maintenance",
                    state,
                    title: window.title,
                    body: window.body,
                    componentIds: window.componentIds
                }
            });
        }
    }
}

const stateKey = (kind: string, state: string) =>
    (kind === "incident" ? `incidentState.${state}` : `notice.maintenance.${state}`) as StatusKey;

/** Sends one batch of one notice. False when there is nothing left to take. */
async function deliverBatch(now: Date): Promise<boolean> {
    const notice = await prisma.statusNotice.findFirst({
        where: { doneAt: null, OR: [{ leaseUntil: null }, { leaseUntil: { lt: now } }] },
        orderBy: { createdAt: "asc" },
        include: {
            page: {
                select: {
                    slug: true,
                    title: true,
                    customDomain: true,
                    published: true,
                    accessSince: true,
                    slackBotToken: true,
                    components: { where: { hidden: false }, select: { id: true, name: true }, take: 100 }
                }
            }
        }
    });
    if (!notice) return false;
    const { count } = await prisma.statusNotice.updateMany({
        where: { id: notice.id, leaseUntil: notice.leaseUntil, cursor: notice.cursor },
        data: { leaseUntil: new Date(now.getTime() + LEASE_MS) }
    });
    if (count !== 1) return true;

    // Nothing of an unpublished page leaves, not even to people who follow it.
    const rows = notice.page.published
        ? await prisma.statusSubscriber.findMany({
              where: {
                  pageId: notice.pageId,
                  verifiedAt: { not: null },
                  // Nobody is told what happened before they signed up.
                  createdAt: {
                      lte: notice.createdAt,
                      ...(notice.page.accessSince ? { gte: notice.page.accessSince } : {})
                  },
                  ...(notice.cursor ? { id: { gt: notice.cursor } } : {})
              },
              orderBy: { id: "asc" },
              take: BATCH,
              select: {
                  id: true,
                  channel: true,
                  destination: true,
                  componentIds: true,
                  token: true,
                  locale: true
              }
          })
        : [];
    const address = await pageAddress(notice.page);
    const components = notice.page.components
        .filter((component) => notice.componentIds.includes(component.id))
        .map((component) => component.name);

    const one = async (row: (typeof rows)[number]) => {
        if (!wants(row.componentIds, notice.componentIds)) return;
        const t = statusCatalogs.translator(statusLocale(row.locale), "statusPages");
        const text = {
            page: notice.page.title,
            title: notice.title,
            state: t(stateKey(notice.kind, notice.state)),
            body: notice.body,
            components,
            url: address
        };
        if (row.channel === "user") {
            await host.notificationsDispatch.notify({
                userId: row.destination,
                event: "status-pages.update",
                title: noticeSubject(text),
                body: notice.body,
                href: `/status/${notice.page.slug}`,
                dedupKey: `status.notice:${notice.id}`
            });
            return;
        }
        const manage = `${address}/subscription/${row.token}`;
        if (row.channel === SLACK_CHANNEL) {
            await postToSlack(
                notice.page.slackBotToken,
                row.destination,
                `${noticeBody(text, t("notice.affects"))}\n\n${t("slack.stop")}`
            );
            return;
        }
        await sendTo(
            { channel: row.channel as PublicChannel, destination: row.destination },
            {
                subject: noticeSubject(text),
                text: `${noticeBody(text, t("notice.affects"))}\n\n${t("notice.stop")}: ${manage}`,
                fields: {
                    event: `${notice.kind}.${notice.state}`,
                    ...text,
                    unsubscribeUrl: manage
                },
                unsubscribeUrl: `${new URL(address).origin}/api/status-pages/unsubscribe/${row.token}`
            }
        );
    };
    for (let at = 0; at < rows.length; at += CONCURRENCY) {
        await Promise.allSettled(rows.slice(at, at + CONCURRENCY).map(one));
    }
    await prisma.statusNotice.updateMany({
        where: { id: notice.id },
        data: {
            leaseUntil: null,
            cursor: rows[rows.length - 1]?.id ?? notice.cursor,
            doneAt: rows.length < BATCH ? new Date() : null
        }
    });
    return true;
}

/** Delivers what is waiting, a bounded number of batches a pass. */
export async function deliverNotices(batches = 20): Promise<void> {
    for (let pass = 0; pass < batches; pass++) {
        if (!(await deliverBatch(new Date()))) return;
    }
}

/** The scheduled pass: announce what began or ended, deliver, and drop
 *  sign-ups nobody confirmed and notices long delivered. */
export async function runNotices(now = new Date()): Promise<void> {
    await announceWindows(now);
    await deliverNotices();
    await prisma.statusSubscriber.deleteMany({
        where: { verifiedAt: null, createdAt: { lt: new Date(now.getTime() - UNCONFIRMED_MS) } }
    });
    await prisma.statusNotice.deleteMany({
        where: { doneAt: { lt: new Date(now.getTime() - KEEP_MS) } }
    });
}
