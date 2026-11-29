/**
 * A reply arriving in an old conversation brings that conversation up to date.
 *
 * The report (BUG-0081): the rail said "Inbox 1" and the inbox showed nothing
 * new. The rail counts unread messages; the list draws conversations from the
 * summary held on each one. The recount after a sync only read the newest five
 * hundred conversations by the date they held, and a reply to one older than
 * that left it holding its old date and "nothing unread" - so it was never among
 * the newest, never recounted, and sat weeks down the list drawn as read.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

interface Thread {
    id: string;
    accountId: string;
    subject: string;
    participants: unknown;
    messageCount: number;
    unreadCount: number;
    starred: boolean;
    important: boolean;
    hasAttachments: boolean;
    size: number;
    snippet: string;
    firstMessageAt: Date;
    lastMessageAt: Date;
}

interface Message {
    threadId: string;
    accountId: string;
    seen: boolean;
    flagged: boolean;
    important: boolean;
    sentAt: Date;
    snippet: string;
    subject: string;
    fromJson: unknown;
    toJson: unknown;
    hasAttachments: boolean;
    size: number;
}

const db = { threads: [] as Thread[], messages: [] as Message[] };

type Where = {
    accountId?: string;
    id?: { in: string[] };
    threadId?: { in: string[] };
    seen?: boolean;
};

function matches(row: Record<string, unknown>, where: Where): boolean {
    if (where.accountId !== undefined && row.accountId !== where.accountId) return false;
    if (where.id && !where.id.in.includes(row.id as string)) return false;
    if (where.threadId && !where.threadId.in.includes(row.threadId as string)) return false;
    if (where.seen !== undefined && row.seen !== where.seen) return false;
    return true;
}

function groupBy(args: { by: ["threadId"]; where: Where; _max?: { sentAt: true } }) {
    const groups = new Map<string, Message[]>();
    for (const message of db.messages.filter((row) => matches({ ...row }, args.where))) {
        groups.set(message.threadId, [...(groups.get(message.threadId) ?? []), message]);
    }
    return [...groups].map(([threadId, rows]) => ({
        threadId,
        _count: { _all: rows.length },
        ...(args._max
            ? { _max: { sentAt: new Date(Math.max(...rows.map((row) => row.sentAt.getTime()))) } }
            : {})
    }));
}

vi.mock("@polaris/db", () => ({
    prisma: {
        mailThread: {
            findMany: async (args: { where: Where; orderBy?: unknown; take?: number }) => {
                const rows = db.threads.filter((row) => matches({ ...row }, args.where));
                if (args.orderBy)
                    rows.sort((a, b) => b.lastMessageAt.getTime() - a.lastMessageAt.getTime());
                return rows.slice(0, args.take ?? rows.length).map((row) => ({ ...row }));
            },
            update: async (args: { where: { id: string }; data: Partial<Thread> }) => {
                const row = db.threads.find((thread) => thread.id === args.where.id);
                if (row) Object.assign(row, args.data);
                return row;
            },
            deleteMany: async (args: { where: Where }) => {
                db.threads = db.threads.filter((row) => !matches({ ...row }, args.where));
                return { count: 0 };
            }
        },
        mailMessage: {
            findMany: async (args: { where: Where }) =>
                db.messages
                    .filter((row) => matches({ ...row }, args.where))
                    .sort((a, b) => a.sentAt.getTime() - b.sentAt.getTime()),
            groupBy
        }
    }
}));
vi.mock("@/lib/auth", () => ({}));
vi.mock("@/lib/audit-service", () => ({ recordAudit: async () => undefined }));

const { refreshThreads } = await import("@/lib/mailbox/sync");

const ACCOUNT = "acc-1";
const DAY = 86_400_000;
const NOW = new Date("2026-11-28T22:07:10Z").getTime();

function message(threadId: string, sentAt: number, seen: boolean): Message {
    return {
        threadId,
        accountId: ACCOUNT,
        seen,
        flagged: false,
        important: false,
        sentAt: new Date(sentAt),
        snippet: `snippet ${threadId}`,
        subject: `subject ${threadId}`,
        fromJson: [{ name: "", address: "sender@example.com" }],
        toJson: [{ name: "", address: "reader@example.com" }],
        hasAttachments: false,
        size: 10
    };
}

/** A conversation whose summary already matches its one read message. */
function settled(id: string, sentAt: number): void {
    const held = message(id, sentAt, true);
    db.messages.push(held);
    db.threads.push({
        id,
        accountId: ACCOUNT,
        subject: held.subject,
        participants: [
            { name: "", address: "sender@example.com" },
            { name: "", address: "reader@example.com" }
        ],
        messageCount: 1,
        unreadCount: 0,
        starred: false,
        important: false,
        hasAttachments: false,
        size: 10,
        snippet: held.snippet,
        firstMessageAt: held.sentAt,
        lastMessageAt: held.sentAt
    });
}

/** Unread mail in the inbox, the way the rail counts it: by message. */
function railCount(): number {
    return db.messages.filter((row) => !row.seen).length;
}

/** Unread the list draws, the way it draws it: by conversation. */
function listCount(): number {
    return db.threads.reduce((total, thread) => total + thread.unreadCount, 0);
}

describe("the recount after a sync", () => {
    beforeEach(() => {
        db.threads = [];
        db.messages = [];
        // Five hundred newer conversations, then the old one somebody answers.
        for (let index = 0; index < 500; index += 1)
            settled(`recent-${index}`, NOW - DAY - index * 1000);
        settled("old", NOW - 13 * DAY);
    });

    it("recounts an old conversation a reply has just arrived in", async () => {
        db.messages.push(message("old", NOW, false));
        expect(railCount()).toBe(1);
        expect(listCount()).toBe(0);

        await refreshThreads(ACCOUNT);

        const old = db.threads.find((thread) => thread.id === "old");
        expect(old).toMatchObject({ messageCount: 2, unreadCount: 1 });
        // Back at the top of the list, where the newest mail is.
        expect(old?.lastMessageAt.getTime()).toBe(NOW);
        expect(listCount()).toBe(railCount());
    });

    it("recounts an old conversation that was read somewhere else", async () => {
        // Counted while it was still unread; then opened on a phone.
        const old = db.threads.find((thread) => thread.id === "old");
        if (old) old.unreadCount = 1;
        expect(listCount()).toBe(1);
        for (const row of db.messages) row.seen = true;

        await refreshThreads(ACCOUNT);

        expect(old?.unreadCount).toBe(0);
        expect(listCount()).toBe(railCount());
    });

    it("drops an old conversation whose every message has gone", async () => {
        db.messages = db.messages.filter((row) => row.threadId !== "old");

        await refreshThreads(ACCOUNT);

        expect(db.threads.some((thread) => thread.id === "old")).toBe(false);
        expect(db.threads).toHaveLength(500);
    });

    it("rewrites nothing when every summary already matches", async () => {
        const before = JSON.stringify(db.threads);
        await refreshThreads(ACCOUNT);
        expect(JSON.stringify(db.threads)).toBe(before);
    });
});
