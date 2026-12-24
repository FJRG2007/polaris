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
/** Holds every byte delete until it is opened: the moment a racing reuse lands in. */
let deleting: Promise<void> | null = null;

/** Just the filter shapes the modules under test use. */
function matches(row: Row, where: Row | undefined): boolean {
    if (!where) return true;
    for (const [key, want] of Object.entries(where)) {
        if (key === "OR") {
            if (!(want as Row[]).some((one) => matches(row, one))) return false;
            continue;
        }
        if (key === "AND") {
            if (!(want as Row[]).every((one) => matches(row, one))) return false;
            continue;
        }
        if (key === "NOT") {
            if (matches(row, want as Row)) return false;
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
                if (typeof have !== "string" || !have.startsWith(spec.startsWith as string))
                    return false;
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
        findFirst: async ({ where }: { where?: Row }) =>
            rows().find((row) => matches(row, where)) ?? null,
        count: async ({ where }: { where?: Row }) =>
            rows().filter((row) => matches(row, where)).length,
        create: async ({ data }: { data: Row }) => {
            const row = {
                id:
                    name === "up"
                        ? `44444444-4444-4444-8444-${String(rows().length + 1).padStart(12, "0")}`
                        : `${name}-${rows().length + 1}`,
                createdAt: new Date(),
                ...data
            };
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

/** The advisory locks, as a queue per key: what the database would make wait. */
const locks = new Map<string, Promise<void>>();
let lockedKeys: string[][] = [];

vi.mock("@polaris/db", () => {
    const tables = {
        chatAttachment: table(
            () => attachments,
            (next) => (attachments = next),
            "att"
        ),
        chatUpload: table(
            () => uploads,
            (next) => (uploads = next),
            "up"
        ),
        chatScheduledFile: table(
            () => scheduled,
            (next) => (scheduled = next),
            "sch"
        )
    };
    return {
        prisma: {
            ...tables,
            $transaction: async (run: (tx: unknown) => Promise<unknown>) => {
                const releases: (() => void)[] = [];
                const tx = {
                    ...tables,
                    $executeRaw: async (_sql: TemplateStringsArray, keys: string[]) => {
                        lockedKeys.push(keys);
                        for (const key of [...new Set(keys)].sort()) {
                            const before = locks.get(key) ?? Promise.resolve();
                            let release!: () => void;
                            const mine = new Promise<void>((resolve) => (release = resolve));
                            locks.set(
                                key,
                                before.then(() => mine)
                            );
                            releases.push(release);
                            await before;
                        }
                        return 0;
                    }
                };
                try {
                    return await run(tx);
                } finally {
                    for (const release of releases) release();
                }
            }
        }
    };
});
vi.mock("@polaris/core", () => ({ withTimeout: <T>(work: Promise<T>) => work }));
vi.mock("@/lib/setting-store", () => ({
    getSetting: vi.fn(async () => null),
    setSetting: vi.fn(async () => undefined)
}));
vi.mock("@/lib/chat/report-files", () => ({
    keepChannelForReports: vi.fn(),
    keepForReports: vi.fn()
}));
vi.mock("@/lib/storage-target", () => ({
    AUTOMATIC_TARGET: "auto",
    LOCAL_TARGET: "local",
    resolveStorageTarget: vi.fn(async () => ({
        id: "local",
        name: "this server",
        automatic: true
    })),
    storageTargetOptions: vi.fn(async () => []),
    placeFile: vi.fn(async (input: { path: string }) => {
        written.push(input.path);
        return { targetId: "local" };
    }),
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
            if (deleting) await deleting;
            deleted.push(path);
            missing.add(path);
        },
        list: async () => ({ entries: [] }),
        readStream: async () =>
            new ReadableStream<Uint8Array>({
                start(controller) {
                    controller.enqueue(new Uint8Array([1, 2, 3]));
                    controller.close();
                }
            }),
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
    deleting = null;
    locks.clear();
    lockedKeys = [];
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
        expect(uploads[0]).toMatchObject({
            userId: ME,
            channelId: OTHER,
            path: PATH,
            sha256: HASH,
            sealed: false
        });
    });

    it("also reuses a file the sender staged and has not sent yet", async () => {
        uploads = [
            {
                id: "up-0",
                userId: ME,
                channelId: CHANNEL,
                sha256: HASH,
                sealed: false,
                path: PATH,
                connectionId: null,
                size: 1024n,
                createdAt: new Date()
            }
        ];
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
        for (const over of [
            { sealed: true },
            { viewOnce: true },
            { borrowed: true },
            { path: "view-once-spent" },
            { message: gone }
        ]) {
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
        await attachmentsLib.removeStoredFiles([{ connectionId: null, path: PATH }], "chat", {
            messageId: "msg-1"
        });
        expect(deleted).toEqual([]);
    });

    it("is freed when the message letting go is the only one left", async () => {
        attachments = [mine({ messageId: "msg-1" })];
        await attachmentsLib.removeStoredFiles([{ connectionId: null, path: PATH }], "chat", {
            messageId: "msg-1"
        });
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
        expect(
            (await shared.keptOutsideChannels([`polaris/chat/${CHANNEL}`], [CHANNEL])).size
        ).toBe(0);
    });
});

describe("deleting a conversation, continued", () => {
    it("does not keep a file only a scheduled send in the same conversation reads", async () => {
        scheduled = [
            { id: "s-1", path: PATH, posterPath: null, scheduled: { channelId: CHANNEL } }
        ];
        expect(
            (await shared.keptOutsideChannels([`polaris/chat/${CHANNEL}`], [CHANNEL])).size
        ).toBe(0);
        scheduled = [{ id: "s-1", path: PATH, posterPath: null, scheduled: { channelId: OTHER } }];
        expect([
            ...(await shared.keptOutsideChannels([`polaris/chat/${CHANNEL}`], [CHANNEL]))
        ]).toEqual([PATH]);
    });

    it("frees a file it was sent from in another conversation once nobody else reads it", async () => {
        attachments = [
            mine({
                id: "att-9",
                messageId: "msg-9",
                message: { authorId: ME, deletedAt: null, channelId: OTHER }
            })
        ];
        await attachmentsLib.discardChannelFiles([OTHER]);
        expect(deleted).toContain(PATH);
    });

    it("keeps that file while the conversation it was first sent in still reads it", async () => {
        attachments = [
            mine(),
            mine({
                id: "att-9",
                messageId: "msg-9",
                message: { authorId: ME, deletedAt: null, channelId: OTHER }
            })
        ];
        await attachmentsLib.discardChannelFiles([OTHER]);
        expect(deleted).not.toContain(PATH);
    });

    it("never offers a borrowed file as one to free", async () => {
        attachments = [
            mine({ borrowed: true, message: { authorId: ME, deletedAt: null, channelId: OTHER } })
        ];
        expect(await shared.referencedOutside([`polaris/chat/${OTHER}`], [OTHER])).toEqual([]);
    });
});

describe("a report holding a file", () => {
    it("keeps the original while a staged send of the sender still points at it", async () => {
        attachments = [mine()];
        uploads = [{ id: "up-9", path: PATH }];
        const moved = await attachmentsLib.holdFile(
            { connectionId: null, path: PATH },
            "report-1",
            "file-1",
            { attachmentIds: ["att-0"] }
        );
        expect(moved).not.toBeNull();
        expect(deleted).toEqual([]);
    });

    it("moves the original away when the reported message was its only reader", async () => {
        attachments = [mine()];
        await attachmentsLib.holdFile({ connectionId: null, path: PATH }, "report-1", "file-1", {
            attachmentIds: ["att-0"]
        });
        expect(deleted).toEqual([PATH]);
    });
});

describe("a delete and a reuse of the same file at once", () => {
    it("never leaves the new upload pointing at bytes the delete took", async () => {
        attachments = [mine()];
        let open!: () => void;
        deleting = new Promise<void>((resolve) => (open = resolve));
        const removing = attachmentsLib.removeStoredFiles(
            [{ connectionId: null, path: PATH }],
            "chat",
            { messageId: "msg-1" }
        );
        await vi.waitFor(() => expect(lockedKeys).toHaveLength(1));
        const asking = ask();
        await new Promise((resolve) => setTimeout(resolve, 10));
        open();
        await removing;
        expect(await asking).toBeNull();
        expect(deleted[0]).toBe(PATH);
        expect(uploads).toEqual([]);
    });

    it("locks the path and its folder for the reuse, and the path for the delete", async () => {
        attachments = [mine()];
        await ask();
        expect(lockedKeys[0]).toEqual([
            `polaris.chat.file:${PATH}`,
            `polaris.chat.file:polaris/chat/${CHANNEL}`
        ]);
    });
});
