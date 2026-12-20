/**
 * "They can add files. They cannot change or delete what is there."
 *
 * Through the upload route with the real authorization behind it: somebody given
 * the contributor role may upload, and may finish or replace what they put there
 * themselves, and every way of writing over another person's file is refused.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { memoryDriver, type MemoryDriver } from "./fixtures/memory-driver";

const CONNECTION = "018f2b7a-0000-7000-8000-0000000000c1";
const PERSON = "018f2b7a-0000-7000-8000-0000000000a1";
const OWNER = "018f2b7a-0000-7000-8000-0000000000a2";

const CONTRIBUTOR = ["read", "download", "write", "copy"];
const EDITOR = [...CONTRIBUTOR, "rename", "delete"];

let held: string[] = [];
let creators: Record<string, string> = {};
let storage: MemoryDriver;
let locked = false;

vi.mock("@polaris/db", () => ({
    prisma: {
        user: { findUnique: async () => ({ isAdmin: false }) },
        storageConnection: { findUnique: async () => ({ ownerId: OWNER, orgId: null }) },
        driveItemMeta: {
            findMany: async ({ where }: { where: { path: { in: string[] }; creatorId: string } }) =>
                where.path.in
                    .filter((path) => creators[path] === where.creatorId)
                    .map((path) => ({ path })),
            upsert: async ({ create }: { create: { path: string; creatorId: string } }) => {
                creators[create.path] = create.creatorId;
            }
        }
    }
}));
vi.mock("@polaris/config", () => ({ loadEnv: () => ({ POLARIS_AUTH_SECRET: "secret" }) }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock("@/lib/effective-access", () => ({
    effectiveCan: async () => true,
    effectiveIsAdmin: async () => false
}));
vi.mock("@/lib/drive-acl-service", () => ({
    driveDecider: async () => (_path: string, action: string) =>
        held.includes(action) ? "allow" : "implicit-deny"
}));
vi.mock("@/lib/access-lock-service", () => ({
    connectionLocks: async () => (locked ? [{ id: "lock-1" }] : []),
    coveringLock: (locks: { id: string }[]) => locks[0] ?? null,
    lockUnlockCookie: (id: string) => id,
    verifyLockUnlock: () => false
}));
vi.mock("@/lib/storage-service", () => ({
    CONTAINER_CONNECTION_PREFIX: "container:",
    HOST_CONNECTION_PREFIX: "host:",
    getDriverForConnection: async () => storage.driver
}));
vi.mock("@/lib/drive/limits-service", () => ({
    reserveUpload: async () => ({
        maxBytes: null,
        reason: null,
        refused: false,
        release: async () => undefined
    })
}));
vi.mock("@/lib/api-session", () => ({ apiUser: async () => ({ id: PERSON, isAdmin: false }) }));
vi.mock("@/lib/session", () => ({ sessionCan: async () => true }));
vi.mock("@/lib/audit-service", () => ({ recordAudit: async () => undefined }));
vi.mock("@/lib/drive-folder-size", () => ({ invalidateFolderSizes: async () => undefined }));
vi.mock("@/lib/trash-service", () => ({ hasTrash: () => false, trashWithDriver: vi.fn() }));

const route = await import("../../src/app/api/drive/upload/route");
const { driveChangeRefusal } = await import("../../src/lib/drive-authz");
const { clashView } = await import("../../src/lib/drive/clash-view");

function upload(name: string, query: Record<string, string> = {}): Promise<Response> {
    const search = new URLSearchParams({ c: CONNECTION, p: "docs", name, ...query });
    return route.PUT(
        new Request(`https://polaris.test/api/drive/upload?${search}`, {
            method: "PUT",
            body: "new"
        })
    );
}

beforeEach(() => {
    held = CONTRIBUTOR;
    locked = false;
    creators = { "docs/theirs.txt": OWNER };
    storage = memoryDriver({ files: { "docs/theirs.txt": "original" }, dirs: ["docs"] });
});

describe("a contributor", () => {
    it("adds a file", async () => {
        expect((await upload("mine.txt")).status).toBe(200);
        expect(storage.files.get("docs/mine.txt")).toBe("new");
    });

    it.each([
        ["an editor's save", { conflict: "overwrite" }],
        ["a resumed upload", { offset: "4" }],
        ["Replace", { conflict: "replace" }]
    ])("cannot write over somebody else's file by %s", async (_how, query) => {
        expect((await upload("theirs.txt", query)).status).toBe(403);
        expect(storage.files.get("docs/theirs.txt")).toBe("original");
    });

    it("is not offered Replace for somebody else's file", async () => {
        const answer = await upload("theirs.txt");
        expect(answer.status).toBe(409);
        expect((await answer.json()).clash).toMatchObject({
            canReplace: false,
            replaceBlocked: "permission"
        });
    });

    it("may save over and replace what they uploaded themselves", async () => {
        await upload("mine.txt");
        expect((await upload("mine.txt", { conflict: "overwrite" })).status).toBe(200);
        expect((await upload("mine.txt", { conflict: "replace" })).status).toBe(200);
    });

    it("is told which of many files they may replace", async () => {
        creators["docs/mine.txt"] = PERSON;
        const refusal = await driveChangeRefusal(PERSON, CONNECTION, [
            "docs/mine.txt",
            "docs/theirs.txt"
        ]);
        expect(await refusal("docs/mine.txt")).toBeNull();
        expect(await refusal("docs/theirs.txt")).toBe("permission");
    });
});

describe("a contributor uploading a folder onto one somebody else made", () => {
    const folder = {
        path: "docs/album",
        existingPath: "docs/album",
        existingName: "album",
        existingKind: "dir" as const
    };
    const file = {
        path: "docs/theirs.txt",
        existingPath: "docs/theirs.txt",
        existingName: "theirs.txt",
        existingKind: "file" as const
    };

    it("is offered Merge, which overwrites nothing", async () => {
        creators["docs/album"] = OWNER;
        expect(await clashView(PERSON, CONNECTION, "docs", folder, "dir")).toMatchObject({
            canReplace: true,
            replaceBlocked: null
        });
        const refusal = await driveChangeRefusal(PERSON, CONNECTION, ["docs/album"]);
        expect(await refusal("docs/album", "dir")).toBeNull();
    });

    it("is still refused replacing a file they did not create", async () => {
        expect(await clashView(PERSON, CONNECTION, "docs", file, "file")).toMatchObject({
            canReplace: false,
            replaceBlocked: "permission"
        });
    });

    it("is refused when the folder is locked", async () => {
        locked = true;
        expect(await clashView(PERSON, CONNECTION, "docs", folder, "dir")).toMatchObject({
            canReplace: false,
            replaceBlocked: "locked"
        });
    });

    it("is refused without the right to write there", async () => {
        held = ["read", "download"];
        expect(await clashView(PERSON, CONNECTION, "docs", folder, "dir")).toMatchObject({
            canReplace: false,
            replaceBlocked: "permission"
        });
    });
});

describe("anybody else", () => {
    it("who may edit writes over any file", async () => {
        held = EDITOR;
        expect((await upload("theirs.txt", { conflict: "overwrite" })).status).toBe(200);
        expect(storage.files.get("docs/theirs.txt")).toBe("new");
    });

    it("who may only read writes nothing, not even over what they once uploaded", async () => {
        held = ["read", "download"];
        creators["docs/theirs.txt"] = PERSON;
        expect((await upload("theirs.txt", { conflict: "overwrite" })).status).toBe(403);
        expect((await upload("new.txt")).status).toBe(403);
    });
});
