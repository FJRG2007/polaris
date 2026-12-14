/**
 * Drive limits enforced where bytes arrive: the upload route, through the real
 * limits service, with only the database and the storage faked.
 *
 * An oversized file is refused before the storage is opened when its size is
 * declared, and cut off as it arrives when it is not, so nothing over the cap
 * is kept. A resumed upload counts its earlier parts. A user's own override
 * beats their group's. With nothing set, the same upload goes through as it
 * always did and the size is recorded for the uploader.
 */

import { StorageError } from "@polaris/storage";
import { beforeEach, describe, expect, it, vi } from "vitest";

const USER = "00000000-0000-4000-8000-000000000001";
const GROUP = "00000000-0000-4000-8000-000000000002";

let defaults: string | null = null;
let overrides: { scope: string; subjectId: string; limits: string }[] = [];
let usage = 0;
const recorded: unknown[][] = [];
const written: { path: string; bytes: number }[] = [];
const opened = vi.fn();

vi.mock("@polaris/db", () => ({
    prisma: {
        setting: { findUnique: async () => (defaults === null ? null : { value: defaults }) },
        userRole: { findMany: async () => [] },
        groupMember: { findMany: async () => [{ groupId: GROUP }] },
        organizationMember: { findMany: async () => [] },
        driveLimitOverride: { findMany: async () => overrides },
        driveItemMeta: {
            aggregate: async () => ({ _sum: { size: BigInt(usage) } }),
            findUnique: async () => null
        },
        storageConnection: { findUnique: async () => null }
    }
}));
vi.mock("@/lib/api-session", () => ({ apiUser: async () => ({ id: USER, isAdmin: false }) }));
vi.mock("@/lib/session", () => ({ sessionCan: async () => true }));
vi.mock("@/lib/audit-service", () => ({ recordAudit: async () => undefined }));
vi.mock("@/lib/automations/drive-events", () => ({ announceUpload: async () => undefined }));
vi.mock("@/lib/drive-meta-service", () => ({
    recordItemCreator: async (...args: unknown[]) => {
        recorded.push(args);
    }
}));
vi.mock("@/lib/drive-folder-size", () => ({ invalidateFolderSizes: async () => undefined }));
vi.mock("@/lib/drive-authz", () => ({
    DriveAccessError: class extends Error {},
    DriveLockedError: class extends Error {},
    authorizeDrive: async () => undefined
}));
vi.mock("@/lib/storage-service", () => ({
    getDriverForConnection: async () => {
        opened();
        return {
            id: "conn-1",
            mkdir: async () => undefined,
            stat: async (path: string) => {
                throw new StorageError("not_found", path);
            },
            delete: async () => undefined,
            // Reads the body to the end, as a real driver does.
            writeStream: async (path: string, body: ReadableStream<Uint8Array>) => {
                let bytes = 0;
                const reader = body.getReader();
                for (;;) {
                    const { done, value } = await reader.read();
                    if (done) break;
                    bytes += value.byteLength;
                }
                written.push({ path, bytes });
                return { path, size: BigInt(bytes) };
            },
            dispose: async () => undefined
        };
    }
}));

const { forgetSettingReads } = await import("@/lib/setting-store");
const route = await import("../../src/app/api/drive/upload/route");

/** A body that does not say how long it is, in chunks. */
function streamOf(bytes: number): ReadableStream<Uint8Array> {
    let left = bytes;
    return new ReadableStream({
        pull(controller) {
            if (left <= 0) return controller.close();
            const size = Math.min(4, left);
            left -= size;
            controller.enqueue(new Uint8Array(size));
        }
    });
}

function upload(bytes: number, options: { declared?: boolean; offset?: number } = {}): Promise<Response> {
    const query = new URLSearchParams({ c: "conn-1", p: "", name: "file.bin" });
    if (options.offset !== undefined) {
        query.set("offset", String(options.offset));
        query.set("conflict", "overwrite");
    }
    const declared = options.declared ?? true;
    return route.PUT(
        new Request(`https://polaris.invalid/api/drive/upload?${query}`, {
            method: "PUT",
            body: streamOf(bytes),
            headers: declared ? { "content-length": String(bytes) } : {},
            duplex: "half"
        } as RequestInit)
    );
}

beforeEach(() => {
    defaults = null;
    overrides = [];
    usage = 0;
    recorded.length = 0;
    written.length = 0;
    opened.mockClear();
    forgetSettingReads();
});

describe("a drive upload under Drive limits", () => {
    it("goes through as before when nothing is set, and records its size for the uploader", async () => {
        usage = 10 ** 12;
        const answer = await upload(4096);
        expect(answer.status).toBe(200);
        // The name is claimed with an empty write first; the file follows.
        expect(written.at(-1)).toEqual({ path: "file.bin", bytes: 4096 });
        expect(recorded[0]).toEqual(["conn-1", "file.bin", USER, 4096n]);
    });

    it("refuses a declared file over the per-file cap without opening the storage", async () => {
        defaults = JSON.stringify({ maxFileBytes: 10 });
        const answer = await upload(11);
        expect(answer.status).toBe(413);
        expect(await answer.json()).toEqual({ error: "fileTooLarge" });
        expect(opened).not.toHaveBeenCalled();
    });

    it("cuts off an undeclared file at the cap and keeps nothing past it", async () => {
        defaults = JSON.stringify({ maxFileBytes: 10 });
        const answer = await upload(64, { declared: false });
        expect(answer.status).toBe(413);
        // Only the empty claim of the name ever completed.
        expect(written.every((write) => write.bytes === 0)).toBe(true);
    });

    it("refuses an upload that would go past the storage left", async () => {
        defaults = JSON.stringify({ storageBytes: 100 });
        usage = 95;
        const answer = await upload(6);
        expect(answer.status).toBe(413);
        expect(await answer.json()).toEqual({ error: "storageFull" });
        usage = 94;
        expect((await upload(6)).status).toBe(200);
    });

    it("holds the user to their own override over their group's", async () => {
        defaults = JSON.stringify({ storageBytes: 10 });
        overrides = [
            { scope: "group", subjectId: GROUP, limits: JSON.stringify({ storageBytes: null }) },
            { scope: "user", subjectId: USER, limits: JSON.stringify({ storageBytes: 1000 }) }
        ];
        usage = 990;
        expect((await upload(20)).status).toBe(413);
        overrides = overrides.filter((row) => row.scope === "group");
        expect((await upload(20)).status).toBe(200);
    });

    it("counts the parts a resumed upload already wrote towards the file cap", async () => {
        defaults = JSON.stringify({ maxFileBytes: 10 });
        expect((await upload(4, { offset: 7 })).status).toBe(413);
        expect((await upload(3, { offset: 7 })).status).toBe(200);
    });

    it("ignores an override for a group the user is not in", async () => {
        defaults = JSON.stringify({ maxFileBytes: 10 });
        overrides = [
            {
                scope: "group",
                subjectId: "00000000-0000-4000-8000-000000000009",
                limits: JSON.stringify({ maxFileBytes: null })
            }
        ];
        expect((await upload(11)).status).toBe(413);
    });
});
