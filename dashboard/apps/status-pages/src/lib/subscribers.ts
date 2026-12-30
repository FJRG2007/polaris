/**
 * Email subscribers of a public page: they ask, confirm from their own inbox,
 * and are told of each incident update and maintenance once.
 *
 * Asking answers the same whether the address is new, waiting or already
 * subscribed, and does the same amount of work before answering: the message is
 * queued, never sent while the visitor waits.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { host } from "@polaris/app-host";
import { randomBytes } from "node:crypto";
import { statusCatalogs } from "../../messages";

/** Asks from one address, and messages to one mailbox, in a window. */
const PER_IP = 5;
const PER_PAGE = 200;
const IP_WINDOW_MS = 10 * 60_000;
const PAGE_WINDOW_MS = 60 * 60_000;
/** An ask nobody confirmed is forgotten after this long. */
const UNCONFIRMED_MS = 3 * 86_400_000;
const LOG_MS = 30 * 86_400_000;
const RETRY_MS = [60_000, 10 * 60_000, 60 * 60_000];
const BATCH = 100;
const BATCHES_PER_PASS = 10;
const CONCURRENCY = 4;
/** How long a claimed message is held before another pass may try it. */
const CLAIM_MS = 5 * 60_000;

export const SUBSCRIBE_TOKEN = /^[A-Za-z0-9_-]{43}$/;

/**
 * Takes an ask to subscribe. Says only whether this visitor may ask again yet:
 * never what is known about the address.
 */
export async function requestSubscription(
    pageId: string,
    email: string,
    locale: string,
    ip: string,
    now = new Date()
): Promise<"accepted" | "limited"> {
    const perIp = await host.rateLimitService.rateLimit(
        `status.subscribe.ip:${ip}`,
        PER_IP,
        IP_WINDOW_MS
    );
    if (!perIp.ok) return "limited";
    const perPage = await host.rateLimitService.rateLimit(
        `status.subscribe.page:${pageId}`,
        PER_PAGE,
        PAGE_WINDOW_MS
    );
    if (!perPage.ok) return "limited";
    const subscriber = await prisma.statusSubscriber.upsert({
        where: { pageId_email: { pageId, email } },
        create: { pageId, email, locale, token: randomBytes(32).toString("base64url") },
        update: {},
        select: { id: true, confirmedAt: true }
    });
    // One confirmation per mailbox per window, however many times it is asked.
    const window = Math.floor(now.getTime() / IP_WINDOW_MS);
    await prisma.statusMail.createMany({
        data: subscriber.confirmedAt
            ? []
            : [{ subscriberId: subscriber.id, eventKey: `confirm:${window}`, nextAttemptAt: now }],
        skipDuplicates: true
    });
    return "accepted";
}

/** Turns an ask into a subscription; false for a link that leads nowhere. */
export async function confirmSubscription(token: string, now = new Date()): Promise<boolean> {
    if (!SUBSCRIBE_TOKEN.test(token)) return false;
    await prisma.statusSubscriber.updateMany({
        where: { token, confirmedAt: null },
        data: { confirmedAt: now }
    });
    return (await prisma.statusSubscriber.count({ where: { token } })) > 0;
}

/** Forgets the subscriber entirely. Asking twice is not an error. */
export async function unsubscribe(token: string): Promise<void> {
    if (!SUBSCRIBE_TOKEN.test(token)) return;
    await prisma.statusSubscriber.deleteMany({ where: { token } });
}

/** The page a link's subscriber belongs to. */
export async function subscriberSlug(token: string): Promise<string | null> {
    if (!SUBSCRIBE_TOKEN.test(token)) return null;
    const row = await prisma.statusSubscriber.findUnique({
        where: { token },
        select: { page: { select: { slug: true } } }
    });
    return row?.page.slug ?? null;
}

/** Owes every confirmed subscriber of a page one message about one event. */
export async function queueForSubscribers(pageId: string, eventKey: string): Promise<void> {
    await prisma.$executeRaw`
        INSERT INTO "StatusMail" ("id", "subscriberId", "eventKey", "nextAttemptAt")
        SELECT gen_random_uuid(), "id", ${eventKey}, (now() AT TIME ZONE 'UTC')
        FROM "StatusSubscriber"
        WHERE "pageId" = ${pageId}::uuid AND "confirmedAt" IS NOT NULL
        ON CONFLICT ("subscriberId", "eventKey") DO NOTHING`;
}

interface Due {
    readonly id: string;
    readonly eventKey: string;
    readonly attempts: number;
    readonly subscriber: {
        readonly email: string;
        readonly token: string;
        readonly locale: string;
        readonly confirmedAt: Date | null;
        readonly page: {
            readonly slug: string;
            readonly title: string;
            readonly published: boolean;
            readonly customDomain: string | null;
        };
    };
}

/** The subject and body of one owed message, or null when there is nothing to say. */
async function compose(due: Due): Promise<{ subject: string; lines: string[] } | null> {
    const { subscriber } = due;
    const t = statusCatalogs.translator(subscriber.locale as "en-US", "statusPages");
    const page = subscriber.page.title;
    const [kind, ref] = due.eventKey.split(":") as [string, string];
    if (kind === "confirm") {
        if (subscriber.confirmedAt) return null;
        return {
            subject: t("mail.confirmSubject", { page }),
            lines: [t("mail.confirmBody", { page })]
        };
    }
    if (kind === "update") {
        const update = await prisma.statusIncidentUpdate.findUnique({
            where: { id: ref },
            select: {
                state: true,
                body: true,
                incident: { select: { title: true, impact: true } }
            }
        });
        if (!update) return null;
        const state = t(`incidentState.${update.state as "investigating"}`);
        return {
            subject: t("mail.incidentSubject", { page, state, title: update.incident.title }),
            lines: [update.incident.title, state, "", update.body]
        };
    }
    const window = await prisma.statusMaintenance.findUnique({
        where: { id: ref },
        select: { title: true, body: true, startsAt: true, endsAt: true }
    });
    if (!window) return null;
    const when = (at: Date) =>
        `${at.toLocaleString(subscriber.locale, {
            dateStyle: "medium",
            timeStyle: "short",
            timeZone: "UTC"
        })} UTC`;
    return {
        subject: t("mail.maintenanceSubject", { page, title: window.title }),
        lines: [window.title, `${when(window.startsAt)} - ${when(window.endsAt)}`, "", window.body]
    };
}

async function deliver(due: Due, now: Date): Promise<void> {
    const claimed = await prisma.statusMail.updateMany({
        where: { id: due.id, attempts: due.attempts, nextAttemptAt: { lte: now } },
        data: { attempts: { increment: 1 }, nextAttemptAt: new Date(now.getTime() + CLAIM_MS) }
    });
    if (claimed.count !== 1) return;
    const done = (sentAt: Date | null) =>
        prisma.statusMail.updateMany({
            where: { id: due.id },
            data: { nextAttemptAt: null, sentAt }
        });
    const { subscriber } = due;
    const page = subscriber.page;
    const confirming = due.eventKey.startsWith("confirm:");
    const message = page.published ? await compose(due) : null;
    if (!message) {
        await done(null);
        return;
    }
    const base = page.customDomain
        ? `https://${page.customDomain}`
        : (await host.domainService.appBaseUrl()).replace(/\/+$/, "");
    const link = (action: string) =>
        `${base}/api/status-page/${action}?token=${subscriber.token}`;
    const t = statusCatalogs.translator(subscriber.locale as "en-US", "statusPages");
    const footer = confirming
        ? [t("mail.confirmLink"), link("confirm"), "", t("mail.ignore")]
        : [
              t("mail.viewPage"),
              page.customDomain ? base : `${base}/status/${page.slug}`,
              "",
              t("mail.unsubscribe"),
              link("unsubscribe")
          ];
    const { error } = await host.publicMail.send({
        to: subscriber.email,
        subject: message.subject.replace(/[\r\n]+/g, " "),
        text: [...message.lines, "", ...footer].join("\n"),
        headers: {
            "List-Unsubscribe": `<${link("unsubscribe")}>`,
            "List-Unsubscribe-Post": "List-Unsubscribe=One-Click"
        }
    });
    if (!error) {
        await done(now);
        return;
    }
    const retryIn = RETRY_MS[due.attempts];
    if (retryIn === undefined) await done(null);
    else {
        await prisma.statusMail.updateMany({
            where: { id: due.id },
            data: { nextAttemptAt: new Date(now.getTime() + retryIn) }
        });
    }
}

/** Sends what is owed, a bounded amount each pass. */
export async function sendDueMail(now = new Date()): Promise<number> {
    // With no way to send, what is owed waits rather than using up its tries.
    if (!(await host.publicMail.available())) return 0;
    let handled = 0;
    for (let batch = 0; batch < BATCHES_PER_PASS; batch += 1) {
        const due: Due[] = await prisma.statusMail.findMany({
            where: { nextAttemptAt: { lte: now } },
            orderBy: { nextAttemptAt: "asc" },
            take: BATCH,
            select: {
                id: true,
                eventKey: true,
                attempts: true,
                subscriber: {
                    select: {
                        email: true,
                        token: true,
                        locale: true,
                        confirmedAt: true,
                        page: {
                            select: {
                                slug: true,
                                title: true,
                                published: true,
                                customDomain: true
                            }
                        }
                    }
                }
            }
        });
        let next = 0;
        const worker = async () => {
            while (next < due.length) {
                const one = due[next++]!;
                try {
                    await deliver(one, now);
                } catch (caught) {
                    console.warn(
                        `[status-pages] message ${one.id} not sent:`,
                        (caught as Error).message
                    );
                }
            }
        };
        await Promise.all(Array.from({ length: CONCURRENCY }, worker));
        handled += due.length;
        if (due.length < BATCH) break;
    }
    return handled;
}

/** Forgets asks nobody confirmed, and old delivery records. */
export async function pruneSubscribers(now = new Date()): Promise<void> {
    await prisma.statusSubscriber.deleteMany({
        where: { confirmedAt: null, createdAt: { lt: new Date(now.getTime() - UNCONFIRMED_MS) } }
    });
    await prisma.statusMail.deleteMany({
        where: { createdAt: { lt: new Date(now.getTime() - LOG_MS) }, nextAttemptAt: null }
    });
}
