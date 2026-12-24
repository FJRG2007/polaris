/**
 * Deleted mail, or an emptied trash, never comes back on screen for a moment.
 *
 * Reported again after #1576: rows taken out of a list - messages deleted, or a
 * whole trash emptied - vanished, came back for about a second, and vanished
 * again. The screen's ledger was not what failed: a sync pass had read the
 * message from the mail server before the delete, and wrote its row back after
 * the delete had removed it. The pass's own announcement then redrew a list
 * that held it, and the next pass took it away again.
 *
 * Driven end to end with no stand-in for the mail code: the real sync, the real
 * mail actions and the real `imapflow` client talk to an IMAP server on a
 * loopback port whose sessions behave as RFC 3501 says they must; the database
 * is an in-memory one; and the list on screen is the real pending-changes
 * ledger fed with what the server's list query answers, asked for every time
 * the server announces a change - the most a tab could ever see.
 */

import { FakeImapServer } from "../fixtures/fake-imap-server";
import { createMemoryPrisma } from "../fixtures/memory-prisma";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const memory = vi.hoisted(() => ({
    current: null as ReturnType<typeof createMemoryPrisma> | null
}));

vi.mock("@polaris/db", () => ({
    get prisma() {
        return memory.current?.client;
    }
}));
vi.mock("@/lib/mailbox/credentials", () => ({
    MailAuthError: class extends Error {},
    withMailCredential: async (_account: unknown, attempt: (credential: unknown) => unknown) =>
        attempt({ kind: "password", user: "owner@example.test", pass: "fixture" })
}));
vi.mock("@/lib/mailbox/rules", () => ({
    applyRulesToMessage: vi.fn(async () => ({ actions: [], applied: false })),
    filterHeaderNames: async () => []
}));
vi.mock("@/lib/mailbox/spam", () => ({
    judgeArrival: async () => false,
    fileJudgedJunk: async () => undefined,
    teachSpam: async () => undefined
}));
vi.mock("@/lib/mailbox/vacation", () => ({ replyIfAway: async () => false }));
vi.mock("@/lib/mailbox/contacts", () => ({ rememberContacts: async () => undefined }));
vi.mock("@/lib/mailbox/subscriptions", () => ({ recordSubscription: async () => undefined }));
vi.mock("@/lib/automations/app-events", () => ({ anyListening: async () => false }));
vi.mock("@/lib/setting-store", () => ({ getSetting: async () => null }));
vi.mock("@/lib/audit-service", () => ({ audit: async () => undefined }));
vi.mock("@/lib/mailbox/accounts", () => ({
    recordAccountAttempt: async () => undefined,
    recordAccountState: async () => undefined
}));

const { syncFolderNow } = await import("@/lib/mailbox/sync");
const { actOnMessages } = await import("@/lib/mailbox/messages");
const { emptyEveryFolderOfRole, emptyFolderOfRole } = await import("@/lib/mailbox/trash");
const { subscribeMail } = await import("@/lib/mailbox/live");
const { applyRulesToMessage } = await import("@/lib/mailbox/rules");
const { forgetRemoved } = await import("@/lib/mailbox/removed-uids");
const ledger = await import("@/app/(app)/mail/pending-changes");

const USER = "usr_fixture";
const ACCOUNT = "acc_fixture";
const INBOX = "fld_inbox";
const TRASH = "fld_trash";

let server: FakeImapServer;
let db: ReturnType<typeof createMemoryPrisma>;

/** A held IMAP command is one the sync is waiting on: the snippet fetch. */
const SNIPPET_FETCH = (line: string) => /BODY\.PEEK\[(?!HEADER)/i.test(line);

/** Whatever the pass sends after it has read what arrived - `UID FETCH N:*`. */
function afterArrivals(): (line: string) => boolean {
    let read = false;
    return (line) => {
        if (read) return true;
        if (/^UID FETCH \d+:\*/i.test(line)) read = true;
        return false;
    };
}

beforeEach(async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    ledger.resetPendingChanges();
    // Each test's server numbers its mail from one again; the folders are new.
    for (const folder of [INBOX, TRASH]) forgetRemoved(folder);
    server = new FakeImapServer(["INBOX", "Trash"]);
    const port = await server.start();
    db = createMemoryPrisma();
    memory.current = db;
    db.table("mailAccount").push({
        id: ACCOUNT,
        userId: USER,
        orgId: null,
        address: "owner@example.test",
        displayName: "",
        service: "imap",
        auth: "password",
        connectionId: null,
        username: "owner@example.test",
        imapHost: "127.0.0.1",
        imapPort: port,
        imapSecurity: "none",
        state: "ok",
        trashKeepDays: 0
    });
    for (const [id, path, role] of [
        [INBOX, "INBOX", "inbox"],
        [TRASH, "Trash", "trash"]
    ] as const) {
        db.table("mailFolder").push({
            id,
            accountId: ACCOUNT,
            path,
            role,
            uidValidity: null,
            uidNext: null,
            highestModseq: null,
            keywords: false,
            total: 0,
            unread: 0
        });
    }
    for (let at = 1; at <= 3; at += 1) {
        server.deliver("INBOX", {
            messageId: `m${at}@example.test`,
            subject: `Fixture message ${at}`,
            from: `sender${at}@example.test`,
            date: new Date(Date.UTC(2026, 10, at, 9)),
            text: `fixture body ${at}`
        });
    }
    // The mailbox as it stands before anybody acts: both folders read once.
    await syncFolderNow(ACCOUNT, INBOX);
    await syncFolderNow(ACCOUNT, TRASH);
});

afterEach(async () => {
    await server.stop();
    vi.restoreAllMocks();
});

/** What the list endpoint answers for one folder: every conversation with a
 *  message in it - `listThreads`' `messages: { some: ... }` - as Message-Ids. */
function listOf(folderId: string): { id: string; messageIds: string[] }[] {
    const rows = db.table("mailMessage").filter((row) => row.folderId === folderId);
    const threads = new Map<string, string[]>();
    for (const row of rows) {
        const id = String(row.threadId);
        threads.set(id, [...(threads.get(id) ?? []), String(row.messageId)]);
    }
    return [...threads].map(([id, messageIds]) => ({ id, messageIds }));
}

/**
 * The list on screen, the way `mail-view` draws it: each answer, with what the
 * reader just did laid over it by the real ledger. Asked for whenever the
 * server announces a change, and on demand.
 */
function watchScreen(folderId: string, key: string) {
    const drawn: string[][] = [];
    const draw = (): string[] => {
        const requestedAt = Date.now();
        const answer = listOf(folderId);
        const owed = ledger.overlaysFor(ledger.pendingChanges(), requestedAt, Date.now(), key);
        const shown = answer
            .filter((thread) => !owed[thread.id]?.gone)
            .flatMap((thread) => thread.messageIds);
        ledger.noteListAnswer(key, requestedAt, new Set(answer.map((thread) => thread.id)));
        drawn.push(shown);
        return shown;
    };
    const stop = subscribeMail(() => draw());
    return { drawn, draw, stop };
}

function threadOf(folderId: string, messageId: string): { id: string; threadId: string } {
    const row = db
        .table("mailMessage")
        .find((one) => one.folderId === folderId && one.messageId === messageId);
    if (!row) throw new Error(`${messageId} is not held in ${folderId}`);
    return { id: String(row.id), threadId: String(row.threadId) };
}

describe("a message deleted while a sync pass is reading the folder", () => {
    it("is never drawn again once the list has dropped it", async () => {
        // A pass starts - the inbox listener heard the message being opened
        // and marked read - and is caught just after asking what arrived.
        const hold = server.holdNext(afterArrivals());
        const pass = syncFolderNow(ACCOUNT, INBOX);
        await hold.reached;

        const screen = watchScreen(INBOX, "personal.role=inbox");
        const target = threadOf(INBOX, "m3@example.test");
        const pending = ledger.beginChange(
            [target.threadId],
            { gone: true },
            "personal.role=inbox"
        );
        expect(screen.draw()).not.toContain("m3@example.test");

        // Deleted: moved to Trash on the server, its row gone here.
        await actOnMessages(USER, [target.id], "trash", { strict: true });
        pending.settle();
        const settledAt = screen.drawn.length;
        expect(screen.draw()).not.toContain("m3@example.test");

        // The pass goes on with what it read before the delete.
        hold.release();
        await pass;
        await syncFolderNow(ACCOUNT, INBOX);
        screen.draw();
        screen.stop();

        const after = screen.drawn.slice(settledAt);
        expect(after.filter((shown) => shown.includes("m3@example.test"))).toEqual([]);
        expect(after.at(-1)).toEqual(["m1@example.test", "m2@example.test"]);
        expect(listOf(INBOX).flatMap((thread) => thread.messageIds)).not.toContain(
            "m3@example.test"
        );
        // And no rule ran over a message that was being thrown away.
        expect(vi.mocked(applyRulesToMessage)).toHaveBeenCalledTimes(3);
        // It is in the trash, where it went.
        await vi.waitFor(() =>
            expect(listOf(TRASH).flatMap((thread) => thread.messageIds)).toContain(
                "m3@example.test"
            )
        );
    });
});

describe("emptying the trash while a pass is reading it", () => {
    it("never puts a row back into the emptied list", async () => {
        // One message binned and caught up, one moved into the trash by another
        // client a moment ago that Polaris has not read yet.
        await actOnMessages(USER, [threadOf(INBOX, "m2@example.test").id], "trash", {
            strict: true
        });
        await vi.waitFor(() =>
            expect(listOf(TRASH).flatMap((thread) => thread.messageIds)).toContain(
                "m2@example.test"
            )
        );
        server.deliver("Trash", {
            messageId: "m9@example.test",
            subject: "Fixture message 9",
            from: "sender9@example.test",
            date: new Date(Date.UTC(2026, 10, 9, 9)),
            text: "fixture body 9"
        });

        const hold = server.holdNext(SNIPPET_FETCH);
        const pass = syncFolderNow(ACCOUNT, TRASH);
        await hold.reached;

        const key = "personal.role=trash";
        const screen = watchScreen(TRASH, key);
        const shown = listOf(TRASH).map((thread) => thread.id);
        const pending = ledger.beginChange(shown, { gone: true }, key);
        await emptyFolderOfRole(USER, ACCOUNT, "trash");
        pending.settle();
        const settledAt = screen.drawn.length;
        expect(screen.draw()).toEqual([]);

        hold.release();
        await pass;
        await syncFolderNow(ACCOUNT, TRASH);
        screen.draw();
        screen.stop();

        expect(server.uids("Trash")).toEqual([]);
        expect(screen.drawn.slice(settledAt).filter((drawn) => drawn.length > 0)).toEqual([]);
        expect(listOf(TRASH)).toEqual([]);
    });

    it("says so when one mailbox refused, instead of answering emptied", async () => {
        await actOnMessages(USER, [threadOf(INBOX, "m1@example.test").id], "trash", {
            strict: true
        });
        await vi.waitFor(() => expect(listOf(TRASH)).toHaveLength(1));

        // A second mailbox on the same screen whose server cannot be reached.
        db.table("mailAccount").push({
            ...db.table("mailAccount")[0],
            id: "acc_unreachable",
            imapPort: 1
        });
        db.table("mailFolder").push({
            ...db.table("mailFolder").find((row) => row.id === TRASH),
            id: "fld_unreachable_trash",
            accountId: "acc_unreachable"
        });

        await expect(emptyEveryFolderOfRole(USER, "trash", [])).rejects.toThrow();
        // The mailbox that answered was still emptied.
        expect(server.uids("Trash")).toEqual([]);
        expect(listOf(TRASH)).toEqual([]);
    });
});
