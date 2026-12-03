/**
 * A message's edit history, read a page at a time.
 *
 * A message can be edited without limit, so the history is never read whole:
 * newest first, thirty at a time, carried on from a (replacedAt, id) cursor so
 * two edits in the same millisecond keep their place across a page boundary. And
 * every page is authorized on its own - a cursor is a position, not a pass.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_CHAT_RULES, type ChatRules } from "@polaris/core";

interface EditRow {
    id: string;
    messageId: string;
    body: string;
    replacedAt: Date;
}

type EditWhere = {
    messageId: string;
    replacedAt?: { lte: Date };
    OR?: [{ replacedAt: { lt: Date } }, { id: { lt: string } }];
};

let rules: ChatRules = DEFAULT_CHAT_RULES;
let deleted: Date | null = null;
let readable = true;
let edits: EditRow[] = [];
/** Every read of the history table, with how many rows it handed back. */
let reads: { take: number | undefined; returned: number }[] = [];

const BASE = Date.parse("2026-08-15T12:00:00.000Z");

/** A uuid whose order follows `n`, the way uuid(7) ids follow time. */
function id(n: number): string {
    const hex = n.toString(16).padStart(12, "0");
    return `00000000-0000-7000-8000-${hex}`;
}

/** `count` edits, three to a millisecond so ties fall across page boundaries. */
function seed(count: number): void {
    edits = Array.from({ length: count }, (_, n) => ({
        id: id(n),
        messageId: "message-1",
        body: `version ${n}`,
        replacedAt: new Date(BASE + Math.floor(n / 3))
    }));
}

/** Newest first, ties by id, as the index serves them. */
function newestFirst(left: EditRow, right: EditRow): number {
    return right.replacedAt.getTime() - left.replacedAt.getTime() || (right.id < left.id ? -1 : right.id > left.id ? 1 : 0);
}

const notReadable = new Error("not readable");

vi.mock("@/lib/chat/rules", () => ({ rulesForChannel: async () => rules }));
vi.mock("@/lib/chat/live", () => ({ publishChatChange: () => undefined }));

vi.mock("@/lib/chat/access", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/chat/access")>()),
    requireChannel: vi.fn(async () => ({ channel: { id: "channel-1" } }))
}));
vi.mock("@/lib/chat/history-visibility", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/chat/history-visibility")>()),
    requireReadable: vi.fn(async () => {
        if (!readable) throw notReadable;
    })
}));
vi.mock("@/lib/chat/age-gate", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/chat/age-gate")>()),
    requireAgeCleared: vi.fn(async () => undefined)
}));
vi.mock("@/lib/chat/chat-lock", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/chat/chat-lock")>()),
    requireUnlocked: vi.fn(async () => undefined)
}));

vi.mock("@polaris/db", () => ({
    prisma: {
        chatMessage: {
            findUnique: async () => ({ channelId: "channel-1", deletedAt: deleted, clientKey: null })
        },
        chatMessageEdit: {
            findMany: async ({ where, take }: { where: EditWhere; take?: number }) => {
                // `edits` is seeded oldest first, so newest first is walking it
                // backwards - an index scan, and quick at a million rows.
                const found: EditRow[] = [];
                for (let n = edits.length - 1; n >= 0 && found.length < (take ?? Infinity); n--) {
                    const row = edits[n] as EditRow;
                    if (row.messageId !== where.messageId) continue;
                    if (where.replacedAt && row.replacedAt > where.replacedAt.lte) continue;
                    if (where.OR && !(row.replacedAt < where.OR[0].replacedAt.lt || row.id < where.OR[1].id.lt)) continue;
                    found.push(row);
                }
                reads.push({ take, returned: found.length });
                return found.map((row) => ({
                    ...row,
                    e2eeCiphertext: null,
                    e2eeEpoch: null,
                    e2eeSenderLeaf: null,
                    e2eeDevice: null,
                    e2eeSignature: null,
                    e2eeSignatureKey: null,
                    e2eeRevision: null
                }));
            }
        }
    },
    Prisma: { DbNull: null }
}));

const { EDIT_HISTORY_PAGE, editHistory, editHistoryCursorSchema } = await import("@/lib/chat/messages");
const access = await import("@/lib/chat/access");
const visibility = await import("@/lib/chat/history-visibility");
const ageGate = await import("@/lib/chat/age-gate");
const lock = await import("@/lib/chat/chat-lock");

const actor = { id: "ada" };

/** Walk the whole history page by page, as the dialog scrolling to the end would. */
async function walk(): Promise<{ ids: string[]; pages: number }> {
    const ids: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
        const page = await editHistory(actor, "message-1", null, cursor ? editHistoryCursorSchema.parse(cursor) : null);
        ids.push(...page.versions.map((version) => version.id));
        cursor = page.nextCursor;
        pages += 1;
    } while (cursor);
    return { ids, pages };
}

beforeEach(() => {
    rules = { ...DEFAULT_CHAT_RULES, keepEditHistory: true };
    deleted = null;
    readable = true;
    reads = [];
    seed(0);
    vi.clearAllMocks();
});

describe("edit history pages", () => {
    it("answers the newest page with a cursor, newest first", async () => {
        seed(100);
        const page = await editHistory(actor, "message-1");
        expect(page.kept).toBe(true);
        expect(page.versions).toHaveLength(EDIT_HISTORY_PAGE);
        expect(page.versions[0]?.body).toBe("version 99");
        expect(page.versions.map((version) => version.replacedAt)).toEqual(
            [...page.versions.map((version) => version.replacedAt)].sort().reverse()
        );
        expect(page.nextCursor).toBeTypeOf("string");
    });

    it("has no cursor on the last page, the way an old screen's single answer looks", async () => {
        seed(5);
        const page = await editHistory(actor, "message-1");
        expect(page.versions).toHaveLength(5);
        expect(page).not.toHaveProperty("nextCursor");
    });

    it("walks every version exactly once even where timestamps tie across a page boundary", async () => {
        // 3 to a millisecond and 30 to a page: page boundaries land inside ties.
        seed(100);
        const { ids, pages } = await walk();
        expect(pages).toBe(4);
        expect(ids).toEqual([...edits].sort(newestFirst).map((row) => row.id));
        expect(new Set(ids).size).toBe(100);
    });

    it("reads one page of a message edited a million times, never the rest", async () => {
        seed(1_000_000);
        const page = await editHistory(actor, "message-1");
        expect(reads).toEqual([{ take: EDIT_HISTORY_PAGE + 1, returned: EDIT_HISTORY_PAGE + 1 }]);
        expect(page.versions).toHaveLength(EDIT_HISTORY_PAGE);
        expect(page.versions[0]?.body).toBe("version 999999");

        reads = [];
        const next = await editHistory(actor, "message-1", null, editHistoryCursorSchema.parse(page.nextCursor));
        expect(reads).toEqual([{ take: EDIT_HISTORY_PAGE + 1, returned: EDIT_HISTORY_PAGE + 1 }]);
        expect(next.versions[0]?.body).toBe("version 999969");
    });

    it("authorizes every page, so a later one is refused once the reader lost access", async () => {
        seed(100);
        const first = await editHistory(actor, "message-1", "proof");
        expect(access.requireChannel).toHaveBeenCalledTimes(1);

        readable = false;
        await expect(
            editHistory(actor, "message-1", "proof", editHistoryCursorSchema.parse(first.nextCursor))
        ).rejects.toBe(notReadable);
        expect(access.requireChannel).toHaveBeenCalledTimes(2);
        expect(visibility.requireReadable).toHaveBeenCalledTimes(2);
        expect(reads).toHaveLength(1);
    });

    it("asks the age gate and the lock on a later page too", async () => {
        seed(100);
        const first = await editHistory(actor, "message-1", "proof");
        await editHistory(actor, "message-1", "proof", editHistoryCursorSchema.parse(first.nextCursor));
        expect(ageGate.requireAgeCleared).toHaveBeenCalledTimes(2);
        expect(lock.requireUnlocked).toHaveBeenCalledTimes(2);
        expect(lock.requireUnlocked).toHaveBeenLastCalledWith(actor, "channel-1", "proof");
    });

    it("says nothing is kept on a later page once the conversation stopped keeping history", async () => {
        seed(100);
        const first = await editHistory(actor, "message-1");
        rules = { ...DEFAULT_CHAT_RULES, keepEditHistory: false };
        const later = await editHistory(actor, "message-1", null, editHistoryCursorSchema.parse(first.nextCursor));
        expect(later).toEqual({ kept: false, versions: [] });
    });

    it("hands back nothing for a deleted message, whatever the cursor", async () => {
        seed(100);
        const first = await editHistory(actor, "message-1");
        deleted = new Date();
        const later = await editHistory(actor, "message-1", null, editHistoryCursorSchema.parse(first.nextCursor));
        expect(later).toEqual({ kept: false, versions: [] });
    });

    it("takes only a cursor it wrote", () => {
        expect(editHistoryCursorSchema.safeParse("2026-08-15T12:00:00.000Z_00000000-0000-7000-8000-000000000001").success).toBe(true);
        for (const bad of ["", "nonsense", "2026-08-15T12:00:00.000Z", "_00000000-0000-7000-8000-000000000001", "2026-08-15T12:00:00.000Z_not-an-id", "x".repeat(200)]) {
            expect(editHistoryCursorSchema.safeParse(bad).success).toBe(false);
        }
    });
});
