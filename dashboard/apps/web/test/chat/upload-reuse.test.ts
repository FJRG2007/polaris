/**
 * Sending the same file twice stores it once.
 *
 * What is pinned is the decision, not the I/O: whose files may be pointed at (only
 * the asker's own - a hash is never a way to a stranger's upload), what the server
 * records as the hash (what it received, never what it was told), and that a file
 * carried by more than one message is freed by the last of them and not the first.
 * The last one is the data-loss case: a shared path deleted by the first reader to
 * let go is a message that opens as a broken download.
 */

import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;

let attachments: Row[] = [];
let uploads: Row[] = [];
let scheduled: Row[] = [];
let written: string[] = [];
let deleted: string[] = [];
let missing = new Set<string>();

/** Just the filter shapes the modules under test use. */
function matches(row: Row, where: Row | undefined): boolean {
    if (!where) return true;
    for (const [key, want] of Object.entries(where)) {
        if (key === "OR") {
            if (!(want as Row[]).some((one) => matches(row, one))) return false;
            continue;
        }
        const have = row[key];
        if (want !== null && typeof want === "object" && !(want instanceof Date)) {
            const spec = want as Row;
            if ("in" in spec) {
                if (!(spec.in as unknown[]).includes(have)) return false;
            } else if ("not" in spec) {
                if (have === spec.not) return false;
            } else if ("notIn" in spec) {
                if ((spec.notIn as unknown[]).includes(have)) return false;
            } else if ("startsWith" in spec) {
                if (typeof have !== "string" || !have.startsWith(spec.startsWith as string)) return false;
            } else if (!matches((have ?? {}) as Row, spec)) return false;
            continue;
        }
        if (have !== want) return false;
    }
    return true;
}

function table(rows: () => Row[], set: (next: Row[]) => void, name: string) {
    return {
        findMany: async ({ where }: { where?: Row }) => rows().filter((row) => matches(row, where)),
        findFirst: async ({ where }: { where?: Row }) => rows().find((row) => matches(row, where)) ?? null,
        count: async ({ where }: { where?: Row }) => rows().filter((row) => matches(row, where)).length,
        create: async ({ data }: { data: Row }) => {
            const row = { id: name === "up" ? `44444444-4444-4444-8444-${String(rows().length + 1).padStart(12, "0")}` : `${name}-${rows().length + 1}`, createdAt: new Date(), ...data };
            set([...rows(), row]);
            return row;
        },
        delete: async ({ where }: { where: { id: string } }) => {
            set(rows().filter((row) => row.id !== where.id));
            return null;
        },
        deleteMany: async ({ where }: { where: Row }) => {
            const going = rows().filter((row) => matches(row, where));
            set(rows().filter((row) => !going.includes(row)));
            return { count: going.length };
        }
    };
}

vi.mock("@polaris/db", () => ({
    prisma: {
        chatAttachment: table(() => attachments, (next) => (attachments = next), "att"),
        chatUpload: table(() => uploads, (next) => (uploads = next), "up"),
        chatScheduledFile: table(() => scheduled, (next) => (scheduled = next), "sch")
    }
}));
vi.mock("@polaris/core", () => ({}));
vi.mock("@/lib/setting-store", () => ({ getSetting: vi.fn(async () => null), setSetting: vi.fn(async () => undefined) }));
vi.mock("@/lib/chat/report-files", () => ({ keepChannelForReports: vi.fn(), keepForReports: vi.fn() }));
vi.mock("@/lib/storage-target", () => ({
    AUTOMATIC_TARGET: "auto",
    LOCAL_TARGET: "local",
    resolveStorageTarget: vi.fn(async () => ({ id: "local", name: "this server", automatic: true })),
    storageTargetOptions: vi.fn(async () => []),
    placeFile: vi.fn(),
    streamFile: async (input: { path: string; body: ReadableStream<Uint8Array> }) => {
        const reader = input.body.getReader();
        let size = 0;
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            size += value.byteLength;
        }
        written.push(input.path);
        return { targetId: "local", size, fellBackFrom: null };
    },
    driverForTarget: async () => ({
        delete: async (path: string) => {
            deleted.push(path);
        },
        list: async () => ({ entries: [] }),
        stat: async (path: string) => {
            if (missing.has(path)) throw new Error("gone");
            return { path };
        },
        dispose: async () => undefined
    })
}));

const CHANNEL = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const ME = "user-me";
const HIM = "user-him";
const PATH = `polaris/chat/${CHANNEL}/stored`;
const HASH = "a".repeat(64);

const uploadsLib = await import("@/lib/chat/uploads");
const attachmentsLib = await import("@/lib/chat/attachments");
const shared = await import("@/lib/chat/shared-files");

function mine(over: Row = {}): Row {
    return {
        id: "att-0",
        messageId: "msg-1",
        sha256: HASH,
        sealed: false,
        viewOnce: false,
        borrowed: false,
        connectionId: null,
        path: PATH,
        posterPath: null,
        size: 1024n,
        createdAt: new Date(),
        message: { authorId: ME, deletedAt: null, channelId: CHANNEL },
        ...over
    };
}

function ask(over: Partial<Parameters<typeof uploadsLib.reuseUpload>[0]> = {}) {
    return uploadsLib.reuseUpload({
        userId: ME,
        channelId: OTHER,
        sha256: HASH,
        name: "photo.jpg",
        contentType: "image/jpeg",
        spoiler: false,
        biggest: 1024 * 1024,
        ...over
    });
}

function stream(bytes: Uint8Array): ReadableStream<Uint8Array> {
    return new ReadableStream({
        start(controller) {
            controller.enqueue(bytes);
            controller.close();
        }
    });
}

beforeEach(() => {
    attachments = [];
    uploads = [];
    scheduled = [];
    written = [];
    deleted = [];
    missing = new Set();
});

describe("what the server records as the hash", () => {
    it("is what it received, not what it was told", async () => {
        const body = new TextEncoder().encode("the same bytes");
        const staged = await uploadsLib.stageUpload({
            userId: ME,
            channelId: CHANNEL,
            name: "a.txt",
            contentType: "text/plain",
            spoiler: false,
            body: stream(body)
        });
        expect(staged.size).toBe(body.length);
        expect(uploads[0]!.sha256).toBe(createHash("sha256").update(body).digest("hex"));
    });

    it("is never kept for a sealed blob, which would link two conversations", async () => {
        await uploadsLib.stageUpload({
            userId: ME,
            channelId: CHANNEL,
            name: "x",
            contentType: "application/octet-stream",
            spoiler: false,
            sealed: true,
            body: stream(new Uint8Array(8))
        });
        expect(uploads[0]!.sha256).toBeNull();
    });
});

describe("pointing a new upload at a file already stored", () => {
    it("reuses the sender's own file without writing a byte", async () => {
        attachments = [mine()];
        const staged = await ask();
        expect(staged).not.toBeNull();
        expect(written).toEqual([]);
        expect(uploads).toHaveLength(1);
        expect(uploads[0]).toMatchObject({ userId: ME, channelId: OTHER, path: PATH, sha256: HASH, sealed: false });
    });

    it("also reuses a file the sender staged and has not sent yet", async () => {
        uploads = [{ id: "up-0", userId: ME, channelId: CHANNEL, sha256: HASH, sealed: false, path: PATH, connectionId: null, size: 1024n, createdAt: new Date() }];
        expect(await ask()).not.toBeNull();
        expect(uploads.filter((row) => row.path === PATH)).toHaveLength(2);
    });

    it("never hands over somebody else's file for a hash alone", async () => {
        attachments = [mine({ message: { authorId: HIM, deletedAt: null, channelId: CHANNEL } })];
        expect(await ask()).toBeNull();
        expect(uploads).toEqual([]);
    });

    it("does not offer sealed, view-once, borrowed or deleted files", async () => {
        const gone = { authorId: ME, deletedAt: new Date(), channelId: CHANNEL };
        for (const over of [{ sealed: true }, { viewOnce: true }, { borrowed: true }, { path: "view-once-spent" }, { message: gone }]) {
            attachments = [mine(over)];
            expect(await ask()).toBeNull();
        }
    });

    it("refuses a file over this conversation's limit, and a malformed hash", async () => {
        attachments = [mine({ size: 5n * 1024n * 1024n })];
        expect(await ask()).toBeNull();
        expect(await ask({ sha256: "../etc/passwd" })).toBeNull();
    });

    it("answers no, and leaves no reference, when the stored bytes are gone", async () => {
        attachments = [mine()];
        missing.add(PATH);
        expect(await ask()).toBeNull();
        expect(uploads).toEqual([]);
    });
});

describe("a file carried by several messages is freed by the last", () => {
    it("is kept while another message still points at it", async () => {
        attachments = [mine({ messageId: "msg-1" }), mine({ id: "att-1", messageId: "msg-2" })];
        await attachmentsLib.removeStoredFiles([{ connectionId: null, path: PATH }], "chat", { messageId: "msg-1" });
        expect(deleted).toEqual([]);
    });

    it("is freed when the message letting go is the only one left", async () => {
        attachments = [mine({ messageId: "msg-1" })];
        await attachmentsLib.removeStoredFiles([{ connectionId: null, path: PATH }], "chat", { messageId: "msg-1" });
        expect(deleted[0]).toBe(PATH);
    });

    it("is kept while a staged upload or a scheduled send points at it", async () => {
        uploads = [{ id: "up-9", path: PATH }];
        expect((await shared.pathsInUse([PATH])).has(PATH)).toBe(true);
        uploads = [];
        scheduled = [{ id: "s-1", path: PATH, posterPath: null }];
        expect((await shared.pathsInUse([PATH])).has(PATH)).toBe(true);
    });

    it("takes the X in the composer without freeing a file a message still reads", async () => {
        attachments = [mine()];
        const staged = await ask();
        await uploadsLib.discardUpload(ME, staged!.id);
        expect(deleted).toEqual([]);
        expect(attachments).toHaveLength(1);
    });
});

describe("deleting a conversation", () => {
    it("keeps the paths another conversation is still sent from", async () => {
        attachments = [mine({ message: { authorId: ME, deletedAt: null, channelId: OTHER } })];
        const kept = await shared.keptOutsideChannels([`polaris/chat/${CHANNEL}`], [CHANNEL]);
        expect([...kept]).toEqual([PATH]);
    });

    it("keeps nothing when only the deleted conversation reads its own folder", async () => {
        attachments = [mine()];
        expect((await shared.keptOutsideChannels([`polaris/chat/${CHANNEL}`], [CHANNEL])).size).toBe(0);
    });
});
