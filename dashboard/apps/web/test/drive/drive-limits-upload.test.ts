/**
 * Drive limits enforced where bytes arrive: the upload route, through the real
 * limits service, with only the database and the storage faked.
 *
 * An oversized file is refused before the storage is opened when its size is
 * declared, and cut off as it arrives when it is not, so nothing over the cap
 * is kept. A resumed upload counts its earlier parts. A user's own override
 * beats their group's. With nothing set, the same upload goes through as it
 * always did and the size is recorded for the uploader. Uploads running at
 * once hold their room, so together they cannot go past the cap.
 */

import { StorageError } from "@polaris/storage";
import { beforeEach, describe, expect, it, vi } from "vitest";

const USER = "00000000-0000-4000-8000-000000000001";
const GROUP = "00000000-0000-4000-8000-000000000002";

let defaults: string | null = null;
let overrides: { scope: string; subjectId: string; limits: string }[] = [];
let usage = 0;
let reservations: { id: string; bytes: bigint }[] = [];
let lock: Promise<unknown> = Promise.resolve();
const recorded: unknown[][] = [];
const written: { path: string; bytes: number }[] = [];
const touched: string[] = [];
const opened = vi.fn();

vi.mock("@polaris/db", () => {
    const prisma = {
        setting: { findUnique: async () => (defaults === null ? null : { value: defaults }) },
        userRole: { findMany: async () => [] },
        groupMember: { findMany: async () => [{ groupId: GROUP }] },
        organizationMember: { findMany: async () => [] },
        driveLimitOverride: {
            findFirst: async () => (overrides.length ? { id: "any" } : null),
            findMany: async () => overrides
        },
        driveItemMeta: {
            aggregate: async () => ({ _sum: { size: BigInt(usage) } }),
            findUnique: async () => null
        },
        driveUploadReservation: {
            deleteMany: async ({ where }: { where: { id?: string } }) => {
                if (where.id) reservations = reservations.filter((row) => row.id !== where.id);
                return { count: 0 };
            },
            aggregate: async () => ({
                _sum: { bytes: reservations.reduce((sum, row) => sum + row.bytes, 0n) }
            }),
            create: async ({ data }: { data: { bytes: bigint } }) => {
                const row = { id: `r${reservations.length + Math.random()}`, bytes: data.bytes };
                reservations.push(row);
                return { id: row.id };
            }
        },
        storageConnection: { findUnique: async () => null },
        $executeRaw: async () => 0,
        // The advisory lock: one transaction at a time, as Postgres holds it.
        $transaction: (run: (tx: unknown) => Promise<unknown>) => {
            const turn = lock.then(() => run(prisma));
            lock = turn.catch(() => undefined);
            return turn;
        }
    };
    return { prisma };
});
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
    authorizeDrive: async () => undefined,
    authorizeDriveChange: async () => undefined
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
            delete: async (path: string) => {
                touched.push(path);
            },
            // Reads the body to the end, as a real driver does.
            writeStream: async (path: string, body: ReadableStream<Uint8Array>) => {
                touched.push(path);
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

function upload(
    bytes: number,
    options: {
        declared?: boolean;
        offset?: number;
        overwrite?: boolean;
        body?: ReadableStream<Uint8Array>;
    } = {}
): Promise<Response> {
    const query = new URLSearchParams({ c: "conn-1", p: "", name: "file.bin" });
    if (options.overwrite) query.set("conflict", "overwrite");
    if (options.offset !== undefined) {
        query.set("offset", String(options.offset));
        query.set("conflict", "overwrite");
    }
    const declared = options.declared ?? true;
    return route.PUT(
        new Request(`https://polaris.invalid/api/drive/upload?${query}`, {
            method: "PUT",
            body: options.body ?? streamOf(bytes),
            headers: declared ? { "content-length": String(bytes) } : {},
            duplex: "half"
        } as RequestInit)
    );
}

beforeEach(() => {
    defaults = null;
    overrides = [];
    usage = 0;
    reservations = [];
    recorded.length = 0;
    written.length = 0;
    touched.length = 0;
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

    it("holds room for an upload in flight, so a second one at once cannot take it too", async () => {
        defaults = JSON.stringify({ storageBytes: 100 });
        usage = 90;
        let finish: () => void = () => undefined;
        const slow = new ReadableStream<Uint8Array>({
            start(controller) {
                controller.enqueue(new Uint8Array(6));
                finish = () => controller.close();
            }
        });
        const first = upload(6, { body: slow });
        await vi.waitFor(() => expect(reservations).toHaveLength(1));
        const second = await upload(6);
        expect(second.status).toBe(413);
        expect(await second.json()).toEqual({ error: "storageFull" });
        finish();
        expect((await first).status).toBe(200);
        // Released once it landed.
        expect(reservations).toHaveLength(0);
    });

    it("gives the room back when an upload is refused partway", async () => {
        defaults = JSON.stringify({ storageBytes: 100 });
        expect((await upload(200, { declared: false })).status).toBe(413);
        expect(reservations).toHaveLength(0);
    });

    it("leaves the file an editor saves over untouched when the save goes past the cap", async () => {
        defaults = JSON.stringify({ storageBytes: 10 });
        const answer = await upload(64, { declared: false, overwrite: true });
        expect(answer.status).toBe(413);
        expect(touched).not.toContain("file.bin");
        const staged = touched.find((path) => path.startsWith(".file.bin.polaris-upload-"));
        expect(staged).toBeDefined();
        expect(touched.filter((path) => path === staged)).toHaveLength(2);
    });
});
