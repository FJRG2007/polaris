/**
 * The encrypted Drive tree end to end: the browser half (`tree-client.ts`)
 * talking to the real route handler and blob route over a fake database and
 * an in-memory drive.
 *
 * Pinned: names and bytes round-trip and never reach the server in clear; a
 * name taken in a folder is refused; a blob flipped, swapped or cut by the
 * server is refused rather than handed over; a folder injected by the server
 * does not open; a blob longer than declared leaves nothing behind; a folder
 * cannot move into its own subtree; deleting a folder takes its subtree
 * and blobs with it; closing the session in the middle of an upload or a move
 * never seals a key under the zeros it leaves; and an upload's first block is
 * in before the others start, so the folder it makes is made once. Also: a
 * record signed by a Drive key generation a rotation replaced still verifies;
 * a delete whose storage fails is still a delete, and the blob is swept
 * later; a join cut short is joined again; folders on the drive are made one
 * at a time per account; ids are lowercased before use.
 */

import * as driveKeys from "@polaris/chat-crypto/drive-keys";
import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown> & {
    id: string;
    userId: string;
    parentId: string;
    kind: string;
    createdAt: Date;
    updatedAt: Date;
};

const fake = vi.hoisted(() => ({
    nodes: new Map<string, Record<string, unknown>>(),
    blobs: new Map<string, Uint8Array>(),
    times: new Map<string, Date>(),
    hold: null as null | { reached: () => void; release: Promise<void> },
    account: { state: "on" } as null | { state: string },
    sent: [] as string[],
    failDelete: false,
    mkdirActive: 0,
    mkdirPeak: 0,
    beforePost: null as null | (() => void)
}));

/** The where clauses `nodes.ts` uses, and nothing more. */
function matches(row: Record<string, unknown>, where: Record<string, unknown>): boolean {
    return Object.entries(where).every(([field, rule]) => {
        if (rule && typeof rule === "object" && !(rule instanceof Uint8Array)) {
            const value = row[field] as string;
            if ("in" in rule) return (rule as { in: unknown[] }).in.includes(value);
            if ("gt" in rule) return value > (rule as { gt: string }).gt;
            if ("not" in rule)
                return row[field] !== undefined && row[field] !== (rule as { not: unknown }).not;
            return false;
        }
        return row[field] === rule;
    });
}

const sameBytes = (a: unknown, b: unknown) =>
    a instanceof Uint8Array && b instanceof Uint8Array && Buffer.from(a).equals(Buffer.from(b));

vi.mock("@polaris/db", () => {
    const prisma = {
        $executeRaw: async () => 0,
        $transaction: async (work: (tx: unknown) => Promise<unknown>) => work(prisma),
        driveE2eeAccount: { findUnique: async () => fake.account },
        driveE2eeNode: {
            findMany: async ({ where, take }: { where: Record<string, unknown>; take?: number }) =>
                [...fake.nodes.values()]
                    .filter((row) => matches(row, where))
                    .sort((a, b) => String(a.id).localeCompare(String(b.id)))
                    .slice(0, take ?? Infinity),
            findFirst: async ({ where }: { where: Record<string, unknown> }) =>
                [...fake.nodes.values()].find((row) => matches(row, where)) ?? null,
            count: async ({ where }: { where: Record<string, unknown> }) =>
                [...fake.nodes.values()].filter((row) => matches(row, where)).length,
            create: async ({ data }: { data: Row }) => {
                const clash = [...fake.nodes.values()].some(
                    (row) =>
                        row.id === data.id ||
                        (row.userId === data.userId &&
                            row.parentId === data.parentId &&
                            sameBytes(row.nameTag, data.nameTag))
                );
                if (clash) throw Object.assign(new Error("unique"), { code: "P2002" });
                fake.nodes.set(data.id, {
                    ...data,
                    sealedSize: data.sealedSize ?? null,
                    versionId: data.versionId ?? null,
                    blobId: data.blobId ?? null,
                    updatedAt: new Date()
                });
                return data;
            },
            updateMany: async ({
                where,
                data
            }: {
                where: Record<string, unknown>;
                data: Record<string, unknown>;
            }) => {
                const row = [...fake.nodes.values()].find((item) => matches(item, where));
                if (!row) return { count: 0 };
                const clash = [...fake.nodes.values()].some(
                    (item) =>
                        item.id !== row.id &&
                        item.parentId === data.parentId &&
                        sameBytes(item.nameTag, data.nameTag)
                );
                if (clash) throw Object.assign(new Error("unique"), { code: "P2002" });
                Object.assign(row, data);
                return { count: 1 };
            },
            deleteMany: async ({ where }: { where: Record<string, unknown> }) => {
                let count = 0;
                for (const row of [...fake.nodes.values()])
                    if (matches(row, where)) {
                        fake.nodes.delete(row.id as string);
                        count++;
                    }
                return { count };
            }
        }
    };
    return { prisma };
});

const USER = "0193b1d2-0000-7000-8000-0000000000aa";
const user = { id: USER, sessionId: "session-1", viewingAs: null };
vi.mock("@/lib/session", () => ({
    backgroundUser: async () => user,
    sessionCan: async () => true
}));
vi.mock("@/lib/api-session", () => ({ apiUser: async () => user }));
const audit = vi.hoisted(() => ({ actions: [] as string[] }));
vi.mock("@/lib/audit-service", () => ({
    recordAudit: async (event: { action: string }) => void audit.actions.push(event.action)
}));
vi.mock("@/lib/drive/e2ee/service", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    driveE2eeServed: async () => "on"
}));

async function collect(body: ReadableStream<Uint8Array>): Promise<Uint8Array> {
    return new Uint8Array(await new Response(body).arrayBuffer());
}

const limits = vi.hoisted(() => ({
    refuse: null as null | "fileTooLarge" | "storageFull",
    held: [] as { declared: unknown; writtenBefore: unknown }[],
    sizes: new Map<string, number>()
}));

vi.mock("@/lib/drive/limits-service", () => ({
    reserveUpload: async (
        _userId: string,
        options: { declared: unknown; writtenBefore: unknown }
    ) => {
        limits.held.push({ declared: options.declared, writtenBefore: options.writtenBefore });
        return {
            maxBytes: null,
            reason: limits.refuse,
            refused: limits.refuse !== null,
            release: async () => undefined
        };
    },
    forgetItemSizes: async (_connectionId: string, path: string) => {
        for (const at of [...limits.sizes.keys()])
            if (at === path || at.startsWith(`${path}/`)) limits.sizes.set(at, 0);
    }
}));
vi.mock("@/lib/drive-meta-service", () => ({
    recordItemCreator: async (
        _connectionId: string,
        path: string,
        _creatorId: string,
        size: number
    ) => {
        limits.sizes.set(path, Number(size));
    }
}));

vi.mock("@/lib/personal-drive", () => ({
    personalDriveId: (userId: string) => userId,
    personalDriveDriver: async () => ({
        capabilities: { randomRead: true, move: true },
        dispose: async () => undefined,
        mkdir: async () => {
            fake.mkdirActive++;
            fake.mkdirPeak = Math.max(fake.mkdirPeak, fake.mkdirActive);
            await new Promise((resolve) => setTimeout(resolve, 1));
            fake.mkdirActive--;
        },
        move: async (from: string, to: string) => {
            const blob = fake.blobs.get(from);
            if (!blob) throw new Error("missing");
            fake.blobs.delete(from);
            fake.blobs.set(to, blob);
            fake.times.set(to, fake.times.get(from) ?? new Date());
        },
        stat: async (path: string) => {
            const blob = fake.blobs.get(path);
            if (!blob) throw new Error("missing");
            return { kind: "file", size: BigInt(blob.length) };
        },
        writeStream: async (path: string, body: ReadableStream<Uint8Array>) => {
            fake.blobs.set(path, await collect(body));
            fake.times.set(path, new Date());
            return { kind: "file" };
        },
        readStream: async (path: string, range?: { start: number; end: number }) => {
            const hold = fake.hold;
            if (hold) {
                fake.hold = null;
                hold.reached();
                await hold.release;
            }
            const blob = fake.blobs.get(path);
            if (!blob) throw new Error("missing");
            return new Response(range ? blob.slice(range.start, range.end + 1) : blob).body!;
        },
        // Two entries a page, and a folder dated 1970 as S3 and Dropbox list one.
        list: async (path: string, options?: { cursor?: string }) => {
            const under = [...fake.blobs.entries()].filter(([at]) => at.startsWith(`${path}/`));
            if (under.length === 0) throw new Error("missing");
            const folders = [
                ...new Set(
                    under.flatMap(([at]) =>
                        at.slice(path.length + 1).includes("/")
                            ? [at.slice(path.length + 1).split("/")[0]!]
                            : []
                    )
                )
            ];
            const entries = [
                ...folders.map((name) => ({
                    name,
                    path: `${path}/${name}`,
                    kind: "dir",
                    size: 0n,
                    modifiedAt: new Date(0)
                })),
                ...under
                    .filter(([at]) => !at.slice(path.length + 1).includes("/"))
                    .map(([at, blob]) => ({
                        name: at.slice(path.length + 1),
                        path: at,
                        kind: "file",
                        size: BigInt(blob.length),
                        modifiedAt: fake.times.get(at) ?? new Date()
                    }))
            ];
            const from = Number(options?.cursor ?? 0);
            return {
                entries: entries.slice(from, from + 2),
                nextCursor: from + 2 < entries.length ? String(from + 2) : undefined
            };
        },
        delete: async (path: string) => {
            if (fake.failDelete) throw new Error("storage refused");
            fake.blobs.delete(path);
            for (const at of [...fake.blobs.keys()])
                if (at.startsWith(`${path}/`)) fake.blobs.delete(at);
        }
    })
}));

const routes = vi.hoisted(() => ({
    failBlocks: 0,
    blockPuts: [] as string[],
    /** The next block sent waits here, and says so through `reached`. */
    pause: null as null | { reached: () => void; release: Promise<void> },
    handler: null as null | ((request: Request) => Promise<Response>),
    put: null as null | ((request: Request) => Promise<Response>),
    get: null as null | ((request: Request) => Promise<Response>)
}));

vi.mock("@/components/transfers/move-file", () => ({
    sendFile: async (url: string, payload: Blob) => {
        routes.blockPuts.push(url);
        const pause = routes.pause;
        if (pause) {
            routes.pause = null;
            pause.reached();
            await pause.release;
        }
        // A server error on the way, as a restarting server answers.
        if (routes.failBlocks > 0) {
            routes.failBlocks--;
            return { ok: false, status: 503, body: "" };
        }
        const response = await routes.put!(
            new Request(`http://polaris.test${url}`, {
                method: "PUT",
                body: payload,
                duplex: "half"
            } as RequestInit)
        );
        return { ok: response.ok, status: response.status, body: await response.text() };
    }
}));

import * as nodes from "@/lib/drive/e2ee/nodes";
import * as tree from "@/lib/drive/e2ee/tree-client";
import * as zips from "@/lib/drive/e2ee/zip-client";
import * as thumbs from "@/lib/drive/e2ee/thumbnails";
import * as streams from "@/lib/drive/e2ee/stream-client";

/** A service worker controlling the tab, answering the stream ping, while `on`. */
const worker = vi.hoisted(() => ({ on: false }));
vi.stubGlobal("navigator", {
    get serviceWorker() {
        return {
            controller: worker.on
                ? {
                      postMessage: (_message: unknown, ports: MessagePort[]) =>
                          ports[0]!.postMessage("polaris:e2ee-pong")
                  }
                : null,
            addEventListener: () => undefined
        };
    }
});
import { handleDriveE2ee } from "@/lib/drive/e2ee/handler";
import { DELETE, GET, PUT } from "@/app/api/drive/e2ee/blob/route";

routes.handler = handleDriveE2ee;
routes.put = PUT;
routes.get = GET;

vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
    const request = new Request(`http://polaris.test${input}`, init);
    if (request.method === "POST") {
        fake.sent.push(await request.clone().text());
        fake.beforePost?.();
    }
    if (request.method === "DELETE") return DELETE(request);
    return input.startsWith("/api/drive/e2ee/blob") ? GET(request) : handleDriveE2ee(request);
});

async function newSession(): Promise<tree.DriveSession> {
    const driveKey = driveKeys.generateDriveKey();
    const { privateKey, publicKey } = await driveKeys.driveSigningKeyPair(driveKey);
    return {
        userId: USER,
        padding: true,
        signPublicKey: publicKey,
        signingKey: privateKey,
        folderKeys: new Map([["root", driveKeys.generateFolderKey()]])
    };
}

const fileOf = (name: string, size: number, seed = 3) =>
    new File([Uint8Array.from({ length: size }, (_, index) => (index * 13 + seed) & 0xff)], name, {
        type: "application/octet-stream"
    });

async function listed(session: tree.DriveSession, parentId: string): Promise<tree.SealedEntry[]> {
    const result = await tree.listFolder(session, parentId);
    if ("error" in result) throw new Error(result.error);
    return result.entries;
}

describe("encrypted Drive tree", () => {
    beforeEach(() => {
        fake.nodes.clear();
        fake.blobs.clear();
        fake.times.clear();
        fake.hold = null;
        fake.account = { state: "on" };
        fake.sent = [];
        fake.failDelete = false;
        fake.mkdirActive = 0;
        fake.mkdirPeak = 0;
        fake.beforePost = null;
        routes.failBlocks = 0;
        routes.blockPuts = [];
        routes.pause = null;
        limits.refuse = null;
        limits.held = [];
        limits.sizes.clear();
    });

    it("holds an encrypted upload to the uploader's Drive limits and counts what it stored", async () => {
        const session = await newSession();
        limits.refuse = "storageFull";
        expect(await tree.uploadFile(session, "root", fileOf("full.bin", 1000))).toEqual({
            error: "storage-full"
        });
        expect(fake.blobs.size).toBe(0);
        limits.refuse = "fileTooLarge";
        expect(await tree.uploadFile(session, "root", fileOf("big.bin", 1000))).toEqual({
            error: "file-too-large"
        });

        limits.refuse = null;
        limits.held = [];
        const file = fileOf("video.bin", 9 * 1024 * 1024 + 123, 7);
        const uploaded = await tree.uploadFile(session, "root", file);
        if ("error" in uploaded) throw new Error(uploaded.error);
        // Every block is held to the whole file's size for the per-file cap.
        const whole = limits.held.map((one) => Number(one.declared) + Number(one.writtenBefore));
        expect(new Set(whole).size).toBe(1);
        const [blob] = [...fake.blobs.entries()];
        const counted = [...limits.sizes.entries()].filter(([, bytes]) => bytes > 0);
        expect(counted).toEqual([[blob![0], blob![1].length]]);

        const [entry] = await listed(session, "root");
        expect(await tree.deleteNode(session, entry!)).toBe(true);
        expect([...limits.sizes.values()].every((bytes) => bytes === 0)).toBe(true);
    });

    it("round-trips folders, names and bytes, and never sends a name in clear", async () => {
        const session = await newSession();
        const folder = await tree.createFolder(session, "root", "Taxes 2026");
        if ("error" in folder) throw new Error(folder.error);
        const file = fileOf("receipt-secret.pdf", 200_000);
        const uploaded = await tree.uploadFile(session, folder.id, file);
        expect(uploaded).toHaveProperty("id");

        const top = await listed(session, "root");
        expect(top.map((entry) => entry.name)).toEqual(["Taxes 2026"]);
        expect(await tree.openFolder(session, top[0]!)).not.toBeNull();
        const inside = await listed(session, folder.id);
        expect(inside).toHaveLength(1);
        expect(inside[0]).toMatchObject({
            name: "receipt-secret.pdf",
            size: 200_000,
            kind: "file"
        });

        const opened = await tree.openFile(session, inside[0]!);
        if ("error" in opened) throw new Error(opened.error);
        expect(
            Buffer.from(await opened.arrayBuffer()).equals(Buffer.from(await file.arrayBuffer()))
        ).toBe(true);

        const everything =
            fake.sent.join("\n") +
            [...fake.nodes.values()]
                .map((row) => Buffer.from(row.metadata as Uint8Array).toString("latin1"))
                .join("");
        expect(everything).not.toContain("Taxes");
        expect(everything).not.toContain("receipt");
        const blob = [...fake.blobs.values()][0]!;
        expect(Buffer.from(blob).includes(Buffer.from(await file.slice(0, 64).arrayBuffer()))).toBe(
            false
        );
    });

    it("refuses a name already taken in the folder, whatever its case", async () => {
        const session = await newSession();
        expect(await tree.createFolder(session, "root", "Photos")).toHaveProperty("id");
        expect(await tree.createFolder(session, "root", "photos")).toEqual({ error: "name-taken" });
    });

    it("refuses a blob the server flipped, swapped or cut", async () => {
        const session = await newSession();
        await tree.uploadFile(session, "root", fileOf("a.bin", 100_000, 1));
        await tree.uploadFile(session, "root", fileOf("b.bin", 100_000, 2));
        const [a, b] = await listed(session, "root");
        const pathOf = (entry: tree.SealedEntry) =>
            nodes.blobPath(fake.nodes.get(entry.id)!.blobId as string);

        const original = fake.blobs.get(pathOf(a!))!;
        const flipped = original.slice();
        flipped[5000]! ^= 1;
        fake.blobs.set(pathOf(a!), flipped);
        expect(await tree.openFile(session, a!)).toEqual({ error: "tampered" });

        fake.blobs.set(pathOf(a!), fake.blobs.get(pathOf(b!))!);
        expect(await tree.openFile(session, a!)).toEqual({ error: "tampered" });

        fake.blobs.set(pathOf(a!), original.slice(0, original.length - 100));
        expect(await tree.openFile(session, a!)).toEqual({ error: "tampered" });

        fake.blobs.set(pathOf(a!), original);
        expect(await tree.openFile(session, a!)).toBeInstanceOf(Blob);
    });

    it("does not open a folder the server injected under another key", async () => {
        const session = await newSession();
        const intruder = await newSession();
        intruder.folderKeys.set("root", session.folderKeys.get("root")!);
        await tree.createFolder(intruder, "root", "Planted");
        const [planted] = await listed(session, "root");
        expect(planted!.name).toBe("Planted");
        expect(await tree.openFolder(session, planted!)).toBeNull();
    });

    it("leaves nothing behind for a blob longer than declared, and commits only a blob of the declared size", async () => {
        const id = "0193b1d2-0000-7000-8000-0000000000b1";
        const over = await PUT(
            new Request(`http://polaris.test/api/drive/e2ee/blob?id=${id}&size=100`, {
                method: "PUT",
                body: new Uint8Array(200),
                duplex: "half"
            } as RequestInit)
        );
        expect(over.status).toBe(413);
        expect(fake.blobs.size).toBe(0);
        const input = {
            id: "0193b1d2-0000-7000-8000-0000000000c1",
            parentId: "root",
            keyVersion: 1,
            wrappedKey: new Uint8Array(61),
            metadata: new Uint8Array(93),
            nameTag: new Uint8Array(32),
            signature: new Uint8Array(64)
        };
        expect(
            await nodes.createFile(USER, { ...input, versionId: id, blobId: id, sealedSize: 49 })
        ).toBe("no-blob");
    });

    it("refuses a move into the folder's own subtree, and deletes a subtree with its blobs", async () => {
        const session = await newSession();
        const outer = await tree.createFolder(session, "root", "Outer");
        if ("error" in outer) throw new Error(outer.error);
        const inner = await tree.createFolder(session, outer.id, "Inner");
        if ("error" in inner) throw new Error(inner.error);
        await tree.uploadFile(session, inner.id, fileOf("deep.txt", 10));
        const row = fake.nodes.get(outer.id)!;
        const move = {
            id: outer.id,
            parentId: inner.id,
            keyVersion: 1,
            wrappedKey: row.wrappedKey as Uint8Array,
            metadata: row.metadata as Uint8Array,
            nameTag: row.nameTag as Uint8Array,
            signature: row.signature as Uint8Array
        };
        expect(await nodes.updateNode(USER, move)).toBe("cycle");

        const [entry] = await listed(session, "root");
        expect(await tree.renameNode(session, entry!, "Renamed")).toEqual({ id: outer.id });
        const [renamed] = await listed(session, "root");
        expect(renamed!.name).toBe("Renamed");

        expect(fake.blobs.size).toBe(1);
        expect(await tree.deleteNode(session, renamed!)).toBe(true);
        expect(fake.nodes.size).toBe(0);
        expect(fake.blobs.size).toBe(0);
        expect(audit.actions).toContain("drive.e2ee.delete");
    });

    it("drops the blob of a commit refused for its name, and answers a repeated commit as done", async () => {
        const session = await newSession();
        await tree.uploadFile(session, "root", fileOf("same.txt", 10));
        expect(await tree.uploadFile(session, "root", fileOf("SAME.txt", 10))).toEqual({
            error: "name-taken"
        });
        expect(fake.blobs.size).toBe(1);
        const row = fake.nodes.values().next().value!;
        const again = {
            id: row.id as string,
            parentId: "root",
            keyVersion: 1,
            wrappedKey: row.wrappedKey as Uint8Array,
            metadata: row.metadata as Uint8Array,
            nameTag: row.nameTag as Uint8Array,
            signature: row.signature as Uint8Array
        };
        expect(
            await nodes.createFile(USER, {
                ...again,
                versionId: row.versionId as string,
                blobId: row.blobId as string,
                sealedSize: Number(row.sealedSize)
            })
        ).toBe("exists");
        expect(tree.freeName("same.txt", new Set(["same.txt", "same (2).txt"]))).toBe(
            "same (3).txt"
        );
        expect(tree.freeName("README", new Set(["readme"]))).toBe("README (2)");
    });

    it("refuses new files while the account's encryption is off", async () => {
        fake.account = { state: "off" };
        const session = await newSession();
        expect(await tree.createFolder(session, "root", "Nope")).toEqual({ error: "not-on" });
    });
    it("uploads a large file in 4 MiB blocks, sends a failed block again, and joins them into one blob", async () => {
        const session = await newSession();
        const file = fileOf("video.bin", 9 * 1024 * 1024 + 123, 7);
        routes.failBlocks = 1;
        const uploaded = await tree.uploadFile(session, "root", file);
        if ("error" in uploaded) throw new Error(uploaded.error);
        const blocks = routes.blockPuts.filter((url) => url.includes("&block="));
        // Three blocks, one of them twice.
        expect(new Set(blocks).size).toBe(3);
        expect(blocks).toHaveLength(4);
        // Joined, and the blocks gone.
        expect([...fake.blobs.keys()].filter((path) => path.includes("/parts/"))).toEqual([]);
        expect(fake.blobs.size).toBe(1);
        const [entry] = await listed(session, "root");
        const opened = await tree.openFile(session, entry!);
        if ("error" in opened) throw new Error(opened.error);
        expect(
            Buffer.from(await opened.arrayBuffer()).equals(Buffer.from(await file.arrayBuffer()))
        ).toBe(true);
    });

    it("answers a block already in as done, and refuses a block past the end", async () => {
        const id = "0193b1d2-0000-7000-8000-0000000000d1";
        const size = 5 * 1024 * 1024;
        const put = (block: number, bytes: number) =>
            PUT(
                new Request(
                    `http://polaris.test/api/drive/e2ee/blob?id=${id}&size=${size}&block=${block}`,
                    { method: "PUT", body: new Uint8Array(bytes), duplex: "half" } as RequestInit
                )
            );
        expect((await put(1, 1024 * 1024)).status).toBe(201);
        expect((await put(1, 1024 * 1024)).status).toBe(200);
        expect((await put(2, 10)).status).toBe(400);
        // A short block leaves nothing, so the resumed upload sends it whole.
        expect((await put(0, 100)).status).toBe(400);
        const present = await GET(
            new Request(`http://polaris.test/api/drive/e2ee/blob?upload=${id}&size=${size}`)
        );
        expect(await present.json()).toEqual({ present: [1] });
        expect(
            (
                await DELETE(
                    new Request(`http://polaris.test/api/drive/e2ee/blob?upload=${id}`, {
                        method: "DELETE"
                    })
                )
            ).status
        ).toBe(204);
        expect(fake.blobs.size).toBe(0);
    });

    it("sweeps only uploads whose newest block is a week old, never one still being sent", async () => {
        const size = 9 * 1024 * 1024;
        const put = (id: string, block: number) =>
            PUT(
                new Request(
                    `http://polaris.test/api/drive/e2ee/blob?id=${id}&size=${size}&block=${block}`,
                    {
                        method: "PUT",
                        body: new Uint8Array(nodes.blockBytes(size, block)!),
                        duplex: "half"
                    } as RequestInit
                )
            );
        const running = "0193b1d2-0000-7000-8000-0000000000e1";
        const abandoned = "0193b1d2-0000-7000-8000-0000000000e2";
        const started = "0193b1d2-0000-7000-8000-0000000000e3";
        expect((await put(running, 1)).status).toBe(201);
        expect((await put(running, 2)).status).toBe(201);
        expect((await put(abandoned, 1)).status).toBe(201);
        const old = new Date(Date.now() - nodes.PARTS_KEPT_MS - 60_000);
        fake.times.set(`${nodes.PARTS_DIR}/${abandoned}/1`, old);
        // The running upload's block 0 sent again after an error, and another upload starting.
        expect((await put(running, 0)).status).toBe(201);
        expect((await put(started, 0)).status).toBe(201);
        const left = [...fake.blobs.keys()].filter((path) =>
            path.startsWith(`${nodes.PARTS_DIR}/`)
        );
        expect(left.filter((path) => path.includes(running))).toHaveLength(3);
        expect(left.filter((path) => path.includes(started))).toHaveLength(1);
        expect(left.filter((path) => path.includes(abandoned))).toEqual([]);
    });

    it("joins a commit sent again while the first is still joining, and a drop waits for the join", async () => {
        const blobId = "0193b1d2-0000-7000-8000-0000000000f1";
        const size = 9 * 1024 * 1024;
        for (const block of [0, 1, 2]) {
            const answer = await PUT(
                new Request(
                    `http://polaris.test/api/drive/e2ee/blob?id=${blobId}&size=${size}&block=${block}`,
                    {
                        method: "PUT",
                        body: new Uint8Array(nodes.blockBytes(size, block)!),
                        duplex: "half"
                    } as RequestInit
                )
            );
            expect(answer.status).toBe(201);
        }
        const input = {
            id: "0193b1d2-0000-7000-8000-0000000000f2",
            parentId: "root",
            keyVersion: 1,
            wrappedKey: new Uint8Array(61),
            metadata: new Uint8Array(93),
            nameTag: new Uint8Array(32),
            signature: new Uint8Array(64),
            versionId: blobId,
            blobId,
            sealedSize: size
        };
        let release!: () => void;
        const reading = new Promise<void>(
            (reached) => (fake.hold = { reached, release: new Promise((done) => (release = done)) })
        );
        const first = nodes.createFile(USER, input);
        await reading;
        const again = nodes.createFile(USER, input);
        const dropped = nodes.dropParts(USER, blobId);
        release();
        await dropped;
        expect([await first, await again].sort()).toEqual(["created", "exists"]);
        expect(fake.blobs.get(nodes.blobPath(blobId))?.length).toBe(size);
        expect([...fake.blobs.keys()].filter((path) => path.includes("/parts/"))).toEqual([]);
    });

    it("drops the blocks of an upload that was stopped", async () => {
        const session = await newSession();
        const stop = new AbortController();
        stop.abort();
        expect(
            await tree.uploadFile(session, "root", fileOf("big.bin", 5 * 1024 * 1024), {
                signal: stop.signal
            })
        ).toEqual({ error: "stopped" });
        expect(fake.blobs.size).toBe(0);
        expect(fake.nodes.size).toBe(0);
    });

    it("moves a file and a folder: the content still opens, the subtree comes along, and a rename keeps the manifest", async () => {
        const session = await newSession();
        const a = await tree.createFolder(session, "root", "A");
        const b = await tree.createFolder(session, "root", "B");
        if ("error" in a || "error" in b) throw new Error("folder");
        const file = fileOf("notes.txt", 70_000, 9);
        await tree.uploadFile(session, a.id, file);
        const inner = await tree.createFolder(session, a.id, "Inner");
        if ("error" in inner) throw new Error(inner.error);
        await tree.uploadFile(session, inner.id, fileOf("deep.txt", 10, 4));

        const [fileEntry, innerEntry] = (await listed(session, a.id)).sort((x, y) =>
            x.kind.localeCompare(y.kind)
        );
        expect(await tree.renameNode(session, fileEntry!, "renamed.txt")).toEqual({
            id: fileEntry!.id
        });
        const [renamed] = (await listed(session, a.id)).filter((entry) => entry.kind === "file");
        expect(renamed!.metadata?.manifest).toBe(fileEntry!.metadata?.manifest);
        // No blob read: the manifest kept in the metadata is enough.
        const reads = vi.fn();
        const before = globalThis.fetch;
        vi.stubGlobal(
            "fetch",
            async (input: string, init?: RequestInit) => (
                input.includes("?node=") && reads(),
                before(input, init)
            )
        );
        expect(await tree.moveNode(session, renamed!, b.id)).toEqual({ id: renamed!.id });
        vi.stubGlobal("fetch", before);
        expect(reads).not.toHaveBeenCalled();
        expect(await tree.moveNode(session, innerEntry!, b.id)).toEqual({ id: innerEntry!.id });

        const inB = await listed(session, b.id);
        expect(inB.map((entry) => entry.name)).toEqual(["Inner", "renamed.txt"]);
        expect(await listed(session, a.id)).toEqual([]);
        const moved = await tree.openFile(session, inB[1]!);
        if ("error" in moved) throw new Error(moved.error);
        expect(
            Buffer.from(await moved.arrayBuffer()).equals(Buffer.from(await file.arrayBuffer()))
        ).toBe(true);

        session.folderKeys.delete(innerEntry!.id);
        expect(await tree.openFolder(session, inB[0]!)).not.toBeNull();
        const deep = await listed(session, inB[0]!.id);
        expect(deep.map((entry) => entry.name)).toEqual(["deep.txt"]);
        expect(await tree.openFile(session, deep[0]!)).toBeInstanceOf(Blob);
    });

    it("refuses to move a file whose key the server swapped, and a folder into its own subtree", async () => {
        const session = await newSession();
        const target = await tree.createFolder(session, "root", "Target");
        if ("error" in target) throw new Error(target.error);
        await tree.uploadFile(session, "root", fileOf("one.bin", 100, 1));
        await tree.uploadFile(session, "root", fileOf("two.bin", 100, 2));
        const entries = await listed(session, "root");
        const one = entries.find((entry) => entry.name === "one.bin")!;
        const two = entries.find((entry) => entry.name === "two.bin")!;
        const swapped = { ...one, node: { ...one.node, wrappedKey: two.node.wrappedKey } };
        expect(await tree.moveNode(session, swapped, target.id)).toEqual({ error: "tampered" });

        const folder = entries.find((entry) => entry.name === "Target")!;
        const child = await tree.createFolder(session, target.id, "Child");
        if ("error" in child) throw new Error(child.error);
        expect(await tree.moveNode(session, folder, child.id)).toEqual({ error: "cycle" });
        expect(await tree.moveNode(session, folder, folder.id)).toEqual({ error: "no-parent" });
    });

    /** Holds the next block sent until the returned release is called. */
    function holdNextBlock(): { reached: Promise<void>; release: () => void } {
        let reached = () => undefined as void;
        let release = () => undefined as void;
        const atBlock = new Promise<void>((resolve) => (reached = resolve));
        routes.pause = { reached, release: new Promise<void>((resolve) => (release = resolve)) };
        return { reached: atBlock, release };
    }

    it("still wraps under the real folder key when the session is closed in the middle of an upload", async () => {
        const session = await newSession();
        const rootKey = session.folderKeys.get("root")!.slice();
        const file = fileOf("closed-mid-way.bin", 50_000, 9);
        const held = holdNextBlock();
        const uploading = tree.uploadFile(session, "root", file);
        await held.reached;
        // Leaving the location: every key the session held is zeroed.
        tree.closeSession(session);
        held.release();
        const uploaded = await uploading;
        if ("error" in uploaded) throw new Error(uploaded.error);

        // Wrapped under the real key: it opens with it, and the zeros open nothing.
        const reopened = { ...session, folderKeys: new Map([["root", rootKey]]) };
        const [entry] = await listed(reopened, "root");
        expect(entry?.name).toBe("closed-mid-way.bin");
        const opened = await tree.openFile(reopened, entry!);
        if ("error" in opened) throw new Error(opened.error);
        expect(
            Buffer.from(await opened.arrayBuffer()).equals(Buffer.from(await file.arrayBuffer()))
        ).toBe(true);
        const row = fake.nodes.get(entry!.id)!;
        await expect(
            driveKeys.unwrapContentKey(new Uint8Array(32), row.wrappedKey as Uint8Array, {
                nodeId: entry!.id,
                versionId: row.versionId as string,
                keyVersion: 1
            })
        ).rejects.toThrow();
    });

    it("refuses outright to seal under a key that was zeroed", async () => {
        const session = await newSession();
        session.folderKeys.get("root")!.fill(0);
        expect(await tree.createFolder(session, "root", "Nope")).toEqual({ error: "failed" });
        expect(await tree.uploadFile(session, "root", fileOf("nope.bin", 10))).toEqual({
            error: "failed"
        });
        expect(fake.nodes.size).toBe(0);
    });

    it("sends the first block alone, before the others start", async () => {
        const session = await newSession();
        const held = holdNextBlock();
        const uploading = tree.uploadFile(session, "root", fileOf("big.bin", 9 * 1024 * 1024, 4));
        await held.reached;
        // Time enough for the sealer to have the next blocks ready.
        for (let tick = 0; tick < 20; tick++)
            await new Promise((resolve) => setTimeout(resolve, 5));
        expect(routes.blockPuts.filter((url) => url.includes("&block="))).toEqual([
            expect.stringContaining("&block=0")
        ]);
        held.release();
        expect(await uploading).toHaveProperty("id");
        expect(routes.blockPuts.filter((url) => url.includes("&block="))).toHaveLength(3);
    });
    it("verifies records signed before a key rotation against the replaced generation's key", async () => {
        const before = await newSession();
        const folder = await tree.createFolder(before, "root", "Archive");
        if ("error" in folder) throw new Error(folder.error);
        const file = fileOf("old.bin", 70_000, 9);
        const uploaded = await tree.uploadFile(before, folder.id, file);
        if ("error" in uploaded) throw new Error(uploaded.error);

        // The rotation: a new Drive key signs from now on, the root key is carried over.
        const nextKey = driveKeys.generateDriveKey();
        const next = await driveKeys.driveSigningKeyPair(nextKey);
        const rootKey = before.folderKeys.get("root")!.slice();
        const fresh = (previous: Uint8Array[]): tree.DriveSession => ({
            userId: USER,
            padding: true,
            signPublicKey: next.publicKey,
            previousSignPublicKeys: previous,
            signingKey: next.privateKey,
            folderKeys: new Map([["root", rootKey.slice()]])
        });

        // Only the current key: nothing written before the rotation verifies.
        const unaware = fresh([]);
        const [onlyFolder] = await listed(unaware, "root");
        expect(await tree.openFolder(unaware, onlyFolder!)).toBeNull();

        const after = fresh([before.signPublicKey]);
        const [archive] = await listed(after, "root");
        expect(await tree.openFolder(after, archive!)).not.toBeNull();
        const [old] = await listed(after, folder.id);
        const opened = await tree.openFile(after, old!);
        if ("error" in opened) throw new Error(opened.error);
        expect(
            Buffer.from(await opened.arrayBuffer()).equals(Buffer.from(await file.arrayBuffer()))
        ).toBe(true);

        // A move re-signs with the current key, which an unaware session then verifies.
        const moved = await tree.moveNode(after, old!, "root");
        expect(moved).toEqual({ id: old!.id });
        const top = await listed(unaware, "root");
        const movedEntry = top.find((entry) => entry.id === old!.id)!;
        const reopened = await tree.openFile(unaware, movedEntry);
        expect(reopened).toBeInstanceOf(Blob);
    });

    it("answers a delete as done when the storage fails to remove the blob, and sweeps the blob once it is a day old", async () => {
        const session = await newSession();
        const uploaded = await tree.uploadFile(session, "root", fileOf("gone.bin", 1000));
        if ("error" in uploaded) throw new Error(uploaded.error);
        const [entry] = await listed(session, "root");
        const blobPath = [...fake.blobs.keys()][0]!;
        fake.failDelete = true;
        expect(await tree.deleteNode(session, entry!)).toBe(true);
        expect(fake.nodes.size).toBe(0);
        expect(fake.blobs.has(blobPath)).toBe(true);
        fake.failDelete = false;

        // A referenced blob and a fresh orphan stay; the day-old orphan goes.
        const kept = await tree.uploadFile(session, "root", fileOf("kept.bin", 1000, 5));
        if ("error" in kept) throw new Error(kept.error);
        const keptPath = [...fake.blobs.keys()].find((path) => path !== blobPath)!;
        const freshOrphan = nodes.blobPath("0193b1d2-0000-7000-8000-0000000000d1");
        fake.blobs.set(freshOrphan, new Uint8Array(100));
        fake.times.set(freshOrphan, new Date());
        const dayOld = new Date(Date.now() - nodes.ORPHAN_KEPT_MS - 60_000);
        fake.times.set(blobPath, dayOld);
        fake.times.set(keptPath, dayOld);
        const { personalDriveDriver } = await import("@/lib/personal-drive");
        const driver = await personalDriveDriver(USER);
        expect(await nodes.sweepOrphanBlobs(driver, USER)).toBe(1);
        expect(fake.blobs.has(blobPath)).toBe(false);
        expect(fake.blobs.has(keptPath)).toBe(true);
        expect(fake.blobs.has(freshOrphan)).toBe(true);
        const [still] = await listed(session, "root");
        expect(await tree.openFile(session, still!)).toBeInstanceOf(Blob);
    });

    it("never sweeps a day-old blob whose node names it in capitals", async () => {
        const blobId = "0193B1D2-0000-7000-8000-0000000000E1";
        const nodeId = "0193b1d2-0000-7000-8000-0000000000e2";
        fake.nodes.set(nodeId, { id: nodeId, userId: USER, blobId });
        const path = nodes.blobPath(blobId);
        fake.blobs.set(path, new Uint8Array(100));
        fake.times.set(path, new Date(Date.now() - nodes.ORPHAN_KEPT_MS - 60_000));
        const { personalDriveDriver } = await import("@/lib/personal-drive");
        expect(await nodes.sweepOrphanBlobs(await personalDriveDriver(USER), USER)).toBe(0);
        expect(fake.blobs.has(path)).toBe(true);
    });

    it("joins the blocks again over a blob a cut-short join left at the wrong size, and leaves no temporary name", async () => {
        const content = await import("@polaris/chat-crypto/drive-content");
        const size = content.sealedContentSize(content.paddedSize(5 * 1024 * 1024, false));
        const blobId = "0193b1d2-0000-7000-8000-0000000000c1";
        for (let block = 0; block < nodes.blockCount(size); block++) {
            const written = await nodes.writeBlock(
                USER,
                blobId,
                size,
                block,
                new Response(new Uint8Array(nodes.blockBytes(size, block)!).fill(block + 1)).body!
            );
            expect(written).toBe("written");
        }
        fake.blobs.set(nodes.blobPath(blobId), new Uint8Array(1234));
        const result = await nodes.createFile(USER, {
            id: "0193b1d2-0000-7000-8000-0000000000c2",
            parentId: "root",
            keyVersion: 1,
            wrappedKey: new Uint8Array(61),
            metadata: new Uint8Array(93),
            nameTag: new Uint8Array(32),
            signature: new Uint8Array(64),
            versionId: "0193b1d2-0000-7000-8000-0000000000c3",
            blobId,
            sealedSize: size
        });
        expect(result).toBe("created");
        expect(fake.blobs.get(nodes.blobPath(blobId))?.length).toBe(size);
        expect(
            [...fake.blobs.keys()].filter(
                (path) => path.includes(".joining-") || path.includes("/parts/")
            )
        ).toEqual([]);
    });

    it("makes folders on the drive one at a time per account, however many blocks arrive at once", async () => {
        const size = 9 * 1024 * 1024;
        const ids = [
            "0193b1d2-0000-7000-8000-0000000000b1",
            "0193b1d2-0000-7000-8000-0000000000b2"
        ];
        await Promise.all(
            ids.flatMap((id) =>
                [0, 1, 2].map((block) =>
                    nodes.writeBlock(
                        USER,
                        id,
                        size,
                        block,
                        new Response(new Uint8Array(nodes.blockBytes(size, block)!)).body!
                    )
                )
            )
        );
        expect(fake.mkdirPeak).toBe(1);
    });

    it("lowercases ids before anything uses them", async () => {
        const { driveE2eeBody } = await import("@/lib/drive/e2ee/schemas");
        const parsed = driveE2eeBody.parse({
            op: "node",
            id: "0193B1D2-0000-7000-8000-0000000000AB"
        });
        expect(parsed).toEqual({ op: "node", id: "0193b1d2-0000-7000-8000-0000000000ab" });
        const listing = driveE2eeBody.parse({
            op: "nodes",
            parentId: "0193B1D2-0000-7000-8000-0000000000AB"
        });
        expect(listing).toMatchObject({ parentId: "0193b1d2-0000-7000-8000-0000000000ab" });
    });

    it("does not keep a folder key made after the session closed", async () => {
        const session = await newSession();
        fake.beforePost = () => {
            fake.beforePost = null;
            tree.closeSession(session);
        };
        const made = await tree.createFolder(session, "root", "Late");
        expect(made).toHaveProperty("id");
        expect(session.folderKeys.size).toBe(0);
    });

    it("streams any byte range of a file, verified, and refuses a stream whose header the server changed", async () => {
        const session = await newSession();
        const file = fileOf("film.mp4", 300_000, 5);
        await tree.uploadFile(session, "root", new File([file], "film.mp4", { type: "video/mp4" }));
        const [entry] = await listed(session, "root");
        worker.on = true;
        const url = await streams.openStream(session, entry!);
        if (typeof url !== "string" || url === "tampered") throw new Error(String(url));
        const token = url.slice(streams.STREAM_PREFIX.length);
        const clear = new Uint8Array(await file.arrayBuffer());
        const asked = await streams.answerRange(token, "bytes=70000-70099");
        expect(asked.status).toBe(206);
        expect(asked.headers["content-range"]).toBe("bytes 70000-70099/300000");
        expect(Buffer.from(asked.body!).equals(Buffer.from(clear.slice(70000, 70100)))).toBe(true);
        const tail = await streams.answerRange(token, "bytes=-10");
        expect(Buffer.from(tail.body!).equals(Buffer.from(clear.slice(-10)))).toBe(true);
        expect((await streams.answerRange(token, "bytes=400000-")).status).toBe(416);
        streams.closeStream(url);
        expect((await streams.answerRange(token, "bytes=0-1")).status).toBe(404);

        const path = nodes.blobPath(fake.nodes.get(entry!.id)!.blobId as string);
        const blob = fake.blobs.get(path)!.slice();
        blob[3]! ^= 1;
        fake.blobs.set(path, blob);
        expect(await streams.openStream(session, entry!)).toBe("tampered");
        worker.on = false;
        expect(await streams.openStream(session, entry!)).toBeNull();
    });

    it("keeps a sealed thumbnail that opens only for its own file", async () => {
        const session = await newSession();
        await tree.uploadFile(session, "root", fileOf("a.bin", 10, 1));
        await tree.uploadFile(session, "root", fileOf("b.bin", 10, 2));
        const [a, b] = await listed(session, "root");
        const picture = Uint8Array.from({ length: 900 }, (_, index) => index & 0xff);
        const contentKey = await driveKeys.unwrapContentKey(
            session.folderKeys.get("root")!,
            Buffer.from(a!.node.wrappedKey, "base64url"),
            {
                nodeId: a!.id,
                versionId: a!.node.versionId!,
                keyVersion: 1
            }
        );
        const sealed = await thumbs.sealThumbnail(
            contentKey,
            { nodeId: a!.id, versionId: a!.node.versionId! },
            picture
        );
        expect(Buffer.from(sealed).includes(Buffer.from(picture.slice(0, 32)))).toBe(false);
        const text = Buffer.from(sealed).toString("base64url");
        const stored = await handleDriveE2ee(
            new Request("http://polaris.test/api/drive/e2ee", {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ op: "set-thumbnail", id: a!.id, thumbnail: text })
            })
        );
        expect(stored.status).toBe(200);
        const asked = await handleDriveE2ee(
            new Request("http://polaris.test/api/drive/e2ee", {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ op: "thumbnails", ids: [a!.id, b!.id] })
            })
        );
        const answer = (await asked.json()) as { thumbnails: Record<string, string> };
        expect(Object.keys(answer.thumbnails)).toEqual([a!.id]);
        const opened = await thumbs.openEntryThumbnail(
            session.folderKeys.get("root")!,
            a!,
            answer.thumbnails[a!.id]!
        );
        expect(opened && Buffer.from(opened).equals(Buffer.from(picture))).toBe(true);
        // Presented as another file's thumbnail, it does not open.
        expect(
            await thumbs.openEntryThumbnail(
                session.folderKeys.get("root")!,
                b!,
                answer.thumbnails[a!.id]!
            )
        ).toBeNull();
    });

    it("zips a folder with its subfolders from files it opened and verified", async () => {
        const session = await newSession();
        const top = await tree.createFolder(session, "root", "Trip");
        if ("error" in top) throw new Error(top.error);
        const inner = await tree.createFolder(session, top.id, "Day 1");
        if ("error" in inner) throw new Error(inner.error);
        const one = fileOf("plan.txt", 1000, 1);
        const two = fileOf("map.bin", 70_000, 2);
        await tree.uploadFile(session, top.id, one);
        await tree.uploadFile(session, inner.id, two);
        const [folder] = await listed(session, "root");
        const zipped = await zips.zipFolder(session, folder!);
        if (!(zipped instanceof Blob)) throw new Error(zipped.error);
        const { default: JSZip } = await import("jszip");
        const archive = await JSZip.loadAsync(await zipped.arrayBuffer());
        expect(
            Buffer.from(await archive.file("plan.txt")!.async("uint8array")).equals(
                Buffer.from(await one.arrayBuffer())
            )
        ).toBe(true);
        expect(
            Buffer.from(await archive.file("Day 1/map.bin")!.async("uint8array")).equals(
                Buffer.from(await two.arrayBuffer())
            )
        ).toBe(true);

        const row = [...fake.nodes.values()].find((item) => item.parentId === inner.id)!;
        const path = nodes.blobPath(row.blobId as string);
        const blob = fake.blobs.get(path)!.slice();
        blob[100]! ^= 1;
        fake.blobs.set(path, blob);
        expect(await zips.zipFolder(session, folder!)).toEqual({ error: "tampered" });
    });

    it("stops a zip that was stopped, between files", async () => {
        const session = await newSession();
        const top = await tree.createFolder(session, "root", "Many");
        if ("error" in top) throw new Error(top.error);
        await tree.uploadFile(session, top.id, fileOf("a.bin", 100, 1));
        await tree.uploadFile(session, top.id, fileOf("b.bin", 100, 2));
        const [folder] = await listed(session, "root");
        const stop = new AbortController();
        const zipped = await zips.zipFolder(session, folder!, {
            signal: stop.signal,
            onFile: () => stop.abort()
        });
        expect(zipped).toEqual({ error: "stopped" });
    });

    it("forgets every stream a session opened once the session closes", async () => {
        const session = await newSession();
        await tree.uploadFile(
            session,
            "root",
            new File([fileOf("song.mp3", 50_000, 3)], "song.mp3", { type: "audio/mpeg" })
        );
        const [entry] = await listed(session, "root");
        worker.on = true;
        const url = await streams.openStream(session, entry!);
        if (typeof url !== "string" || url === "tampered") throw new Error(String(url));
        const token = url.slice(streams.STREAM_PREFIX.length);
        expect((await streams.answerRange(token, "bytes=0-1")).status).toBe(206);
        tree.closeSession(session);
        expect((await streams.answerRange(token, "bytes=0-1")).status).toBe(404);
        worker.on = false;
    });
});
