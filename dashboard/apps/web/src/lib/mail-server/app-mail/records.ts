/**
 * What is known about each message applications sent, and the addresses that are not
 * written to any more.
 */

import { z } from "zod";
import { Prisma, prisma } from "@polaris/db";
import { addressIsBad, type MessageOutcome } from "./outcome";
import { receivedView, type ReceivedView } from "./received-view";

/** How long the record of a message is kept. */
export const KEEP_DAYS = 90;
const PAGE = 50;
const pageSize = z.number().int().min(1).max(200).default(PAGE);

export const RECIPIENT_STATUSES = ["sending", "sent", "delayed", "delivered", "bounced", "complained", "skipped"] as const;
export type RecipientStatus = (typeof RECIPIENT_STATUSES)[number];
export const MESSAGE_STATUSES = ["sending", "waiting", "sent", "delayed", "delivered", "bounced", "complained", "failed"] as const;
export type MessageStatus = (typeof MESSAGE_STATUSES)[number];

/** What each news may replace. Later news about a message can overtake earlier news, so
 *  "sent" never covers "delivered", and a complaint is the last word. */
const REPLACES: Readonly<Record<string, readonly RecipientStatus[]>> = {
    sent: ["sending"],
    delayed: ["sending", "sent", "delayed"],
    delivered: ["sending", "sent", "delayed"],
    bounced: ["sending", "sent", "delayed", "delivered"],
    complained: ["sending", "sent", "delayed", "delivered"]
};

export interface Change {
    /** Null is everybody the message went to. */
    readonly address: string | null;
    readonly status: Exclude<RecipientStatus, "sending" | "skipped">;
    readonly detail?: string;
}

/**
 * Write down news about a message's recipients and what the message amounts to. One
 * writer at a time per message: the engine's notices arrive while it is still being
 * handed over.
 */
export async function settle(serverId: string, messageId: string, changes: readonly Change[]): Promise<boolean> {
    return prisma.$transaction(async (tx) => {
        const [held] = await tx.$queryRaw<{ id: string }[]>(
            Prisma.sql`SELECT "id" FROM "MailAppMessage" WHERE "id" = ${messageId}::uuid AND "serverId" = ${serverId}::uuid FOR UPDATE`
        );
        if (!held) return false;
        for (const change of changes) {
            const { count } = await tx.mailAppRecipient.updateMany({
                where: {
                    messageId,
                    status: { in: [...REPLACES[change.status]!] },
                    ...(change.address ? { address: change.address } : {})
                },
                data: { status: change.status, detail: change.detail || null }
            });
            const bad =
                change.status === "complained" ||
                (change.status === "bounced" && addressIsBad(change.detail ?? ""));
            if (!count || !bad || !change.address) continue;
            await tx.mailAppSuppression.createMany({
                data: {
                    serverId,
                    address: change.address,
                    reason: change.status === "complained" ? "complaint" : "bounce",
                    detail: change.detail || null
                },
                skipDuplicates: true
            });
        }
        await tx.$executeRaw(Prisma.sql`
            UPDATE "MailAppMessage" m SET "updatedAt" = now() AT TIME ZONE 'UTC', "status" = (
                SELECT CASE
                    WHEN bool_or(r."status" = 'complained') THEN 'complained'
                    WHEN bool_or(r."status" = 'bounced') THEN 'bounced'
                    WHEN bool_or(r."status" = 'sending') THEN 'sending'
                    WHEN bool_or(r."status" = 'delayed') THEN 'delayed'
                    WHEN bool_or(r."status" = 'sent') THEN 'sent'
                    WHEN bool_or(r."status" = 'delivered') THEN 'delivered'
                    ELSE 'failed' END
                FROM "MailAppRecipient" r WHERE r."messageId" = m."id")
            WHERE m."id" = ${messageId}::uuid AND m."status" NOT IN ('waiting', 'failed')`);
        return true;
    });
}

export async function noteOutcome(serverId: string, news: MessageOutcome): Promise<void> {
    await settle(serverId, news.messageId, [
        { address: news.address, status: news.outcome, detail: news.detail }
    ]);
}

/** Somebody opened a message or followed a link in it. */
export async function noteSeen(messageId: string, what: "open" | "click"): Promise<void> {
    const now = new Date();
    const open = Prisma.sql`"opens" = "opens" + 1, "openedAt" = COALESCE("openedAt", ${now.toISOString().slice(0, -1)}::text::timestamp)`;
    const click = Prisma.sql`"clicks" = "clicks" + 1, "clickedAt" = COALESCE("clickedAt", ${now.toISOString().slice(0, -1)}::text::timestamp)`;
    // Following a link is having opened it, whether or not its images were shown.
    const first = Prisma.sql`"openedAt" = COALESCE("openedAt", ${now.toISOString().slice(0, -1)}::text::timestamp)`;
    await prisma.$executeRaw(
        Prisma.sql`UPDATE "MailAppMessage" SET ${what === "open" ? open : Prisma.sql`${click}, ${first}`} WHERE "id" = ${messageId}::uuid`
    );
}

// ---------------------------------------------------------------------------
// Reading them
// ---------------------------------------------------------------------------

export const messagesPageSchema = z.object({
    serverId: z.string().uuid(),
    cursor: z.string().uuid().nullable().default(null),
    query: z.string().trim().max(200).default(""),
    status: z.enum(MESSAGE_STATUSES).nullable().default(null),
    limit: pageSize
});

export interface SentMessage {
    readonly id: string;
    readonly from: string;
    readonly subject: string;
    readonly status: MessageStatus;
    readonly error: string | null;
    readonly project: string | null;
    readonly opens: number;
    readonly openedAt: string | null;
    readonly clicks: number;
    readonly clickedAt: string | null;
    readonly createdAt: string;
    readonly recipients: {
        readonly address: string;
        readonly kind: string;
        readonly status: RecipientStatus;
        readonly detail: string | null;
    }[];
}

const shown = {
    id: true,
    fromAddress: true,
    subject: true,
    status: true,
    error: true,
    opens: true,
    openedAt: true,
    clicks: true,
    clickedAt: true,
    createdAt: true,
    sender: { select: { project: { select: { name: true } } } },
    recipients: { select: { address: true, kind: true, status: true, detail: true }, orderBy: { id: "asc" } }
} satisfies Prisma.MailAppMessageSelect;

function viewOf(row: Prisma.MailAppMessageGetPayload<{ select: typeof shown }>): SentMessage {
    return {
        id: row.id,
        from: row.fromAddress,
        subject: row.subject,
        status: row.status as MessageStatus,
        error: row.error,
        project: row.sender?.project.name ?? null,
        opens: row.opens,
        openedAt: row.openedAt?.toISOString() ?? null,
        clicks: row.clicks,
        clickedAt: row.clickedAt?.toISOString() ?? null,
        createdAt: row.createdAt.toISOString(),
        recipients: row.recipients.map((one) => ({ ...one, status: one.status as RecipientStatus }))
    };
}

export async function listMessages(
    input: z.output<typeof messagesPageSchema>
): Promise<{ items: SentMessage[]; next: string | null }> {
    const words = { contains: input.query, mode: "insensitive" as const };
    const rows = await prisma.mailAppMessage.findMany({
        where: {
            serverId: input.serverId,
            ...(input.status ? { status: input.status } : {}),
            ...(input.query
                ? {
                      OR: [
                          { subject: words },
                          { fromAddress: words },
                          { recipients: { some: { address: words } } }
                      ]
                  }
                : {}),
            ...(input.cursor ? { id: { lt: input.cursor } } : {})
        },
        orderBy: { id: "desc" },
        take: input.limit + 1,
        select: shown
    });
    const items = rows.slice(0, input.limit).map(viewOf);
    return { items, next: rows.length > input.limit ? (items.at(-1)?.id ?? null) : null };
}

export async function readMessage(where: {
    id: string;
    serverId?: string | { in: string[] };
    senderId?: string;
}): Promise<SentMessage | null> {
    const row = await prisma.mailAppMessage.findFirst({ where, select: shown });
    return row && viewOf(row);
}

export interface SendingTotals {
    /** People written to, and of those how many got it, did not, or complained. */
    readonly sent: number;
    readonly delivered: number;
    readonly bounced: number;
    readonly complained: number;
    readonly messages: number;
    readonly opened: number;
    readonly clicked: number;
}

export async function sendingTotals(serverId: string, days: number): Promise<SendingTotals> {
    const since = new Date(Date.now() - days * 86_400_000).toISOString().slice(0, -1);
    const recent = Prisma.sql`"serverId" = ${serverId}::uuid AND "createdAt" >= ${since}::text::timestamp`;
    const [[people], [messages]] = await Promise.all([
        prisma.$queryRaw<Record<string, bigint>[]>(Prisma.sql`
            SELECT count(*) FILTER (WHERE r."status" <> 'skipped') AS "sent",
                count(*) FILTER (WHERE r."status" IN ('delivered', 'complained')) AS "delivered",
                count(*) FILTER (WHERE r."status" = 'bounced') AS "bounced",
                count(*) FILTER (WHERE r."status" = 'complained') AS "complained"
            FROM "MailAppRecipient" r JOIN "MailAppMessage" m ON m."id" = r."messageId" WHERE m.${recent}`),
        prisma.$queryRaw<Record<string, bigint>[]>(Prisma.sql`
            SELECT count(*) AS "messages", count("openedAt") AS "opened", count("clickedAt") AS "clicked"
            FROM "MailAppMessage" WHERE ${recent}`)
    ]);
    const of = (row: Record<string, bigint> | undefined, key: string) => Number(row?.[key] ?? 0);
    return {
        sent: of(people, "sent"),
        delivered: of(people, "delivered"),
        bounced: of(people, "bounced"),
        complained: of(people, "complained"),
        messages: of(messages, "messages"),
        opened: of(messages, "opened"),
        clicked: of(messages, "clicked")
    };
}

export const receivedPageSchema = messagesPageSchema.omit({ status: true });

/** What arrived for the projects of a server, newest first. */
export async function listReceived(
    input: z.output<typeof receivedPageSchema>
): Promise<{ items: ReceivedEmail[]; next: string | null }> {
    const words = { contains: input.query, mode: "insensitive" as const };
    const rows = await prisma.mailAppReceived.findMany({
        where: {
            serverId: input.serverId,
            ...(input.query ? { OR: [{ subject: words }, { fromAddress: words }, { toAddress: words }] } : {}),
            ...(input.cursor ? { id: { lt: input.cursor } } : {})
        },
        orderBy: { id: "desc" },
        take: input.limit + 1,
        include: { sender: { select: { project: { select: { name: true } } } } }
    });
    const items = rows.slice(0, input.limit).map((row) => ({
        ...receivedView(row),
        project: row.sender.project.name
    }));
    return { items, next: rows.length > input.limit ? (items.at(-1)?.id ?? null) : null };
}

export interface ReceivedEmail extends ReceivedView {
    readonly project: string;
}

// ---------------------------------------------------------------------------
// Addresses not written to
// ---------------------------------------------------------------------------

export const suppressedPageSchema = z.object({
    serverId: z.string().uuid(),
    cursor: z.string().max(254).nullable().default(null),
    query: z.string().trim().toLowerCase().max(200).default(""),
    limit: pageSize
});

export interface SuppressedAddress {
    readonly address: string;
    readonly reason: "bounce" | "complaint" | "manual";
    readonly detail: string | null;
    readonly createdAt: string;
}

export async function listSuppressed(
    input: z.output<typeof suppressedPageSchema>
): Promise<{ items: SuppressedAddress[]; next: string | null }> {
    const rows = await prisma.mailAppSuppression.findMany({
        where: {
            serverId: input.serverId,
            address: {
                ...(input.query ? { contains: input.query } : {}),
                ...(input.cursor ? { gt: input.cursor } : {})
            }
        },
        orderBy: { address: "asc" },
        take: input.limit + 1
    });
    const items = rows.slice(0, input.limit).map((row) => ({
        address: row.address,
        reason: row.reason as SuppressedAddress["reason"],
        detail: row.detail,
        createdAt: row.createdAt.toISOString()
    }));
    return { items, next: rows.length > input.limit ? (items.at(-1)?.address ?? null) : null };
}

export async function suppressedAmong(serverId: string, addresses: readonly string[]): Promise<Set<string>> {
    const rows = await prisma.mailAppSuppression.findMany({
        where: { serverId, address: { in: [...addresses] } },
        select: { address: true }
    });
    return new Set(rows.map((row) => row.address));
}

export async function suppress(serverId: string, address: string): Promise<void> {
    await prisma.mailAppSuppression.createMany({
        data: { serverId, address, reason: "manual" },
        skipDuplicates: true
    });
}

export async function unsuppress(serverId: string, address: string): Promise<void> {
    await prisma.mailAppSuppression.deleteMany({ where: { serverId, address } });
}
