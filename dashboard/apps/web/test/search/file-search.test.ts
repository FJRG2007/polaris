/**
 * The Files command's server side: every drive the reader can open is walked
 * with Drive's own refusals (denied folders, locks, the trash), the matches are
 * ranked and cut into pages; a file's details read EXIF and keep the position
 * from anybody who does not own the picture.
 */

import { exifBlock } from "../helpers/exif-block";
import { describe, expect, it, vi, beforeEach } from "vitest";

interface FakeEntry {
    name: string;
    path: string;
    kind: "file" | "dir";
    size: bigint;
    modifiedAt: Date;
}

const OWNED = "0190a3c0-0000-7000-8000-000000000001";
const trees: Record<string, Record<string, FakeEntry[]>> = {};
const denied = new Set<string>();
const locked: string[] = [];
let ownerId: string | null = null;
let headBytes = new Uint8Array();

function entry(path: string, kind: "file" | "dir" = "file"): FakeEntry {
    return { name: path.split("/").pop()!, path, kind, size: 10n, modifiedAt: new Date("2026-11-01T00:00:00Z") };
}

vi.mock("@/lib/session", () => ({ sessionCan: vi.fn(async () => true) }));
vi.mock("@/lib/workspace-scope", () => ({ scopeOrgIdFor: vi.fn(async () => null) }));
vi.mock("@/lib/system-paths", () => ({ isReservedRootPath: (path: string) => path === ".polaris" }));
vi.mock("@/lib/access-lock-service", () => ({ listLocks: vi.fn(async () => locked.map((path) => ({ path }))) }));
vi.mock("@/lib/storage-service", () => ({
    listAccessibleConnections: vi.fn(async () => Object.keys(trees).map((id) => ({ id, name: `Drive ${id}` }))),
    getDriverForConnection: vi.fn(async (id: string) => driverFor(id))
}));
vi.mock("@/lib/drive-authz", () => {
    class DriveAccessError extends Error {}
    class DriveLockedError extends Error {}
    return {
        DriveAccessError,
        DriveLockedError,
        authorizeDrive: vi.fn(async (_user: string, _c: string, path: string, action: string) => {
            if (action === "download" && denied.has(`download:${path}`)) throw new DriveAccessError("no");
        }),
        drivePathFilter: vi.fn(async () => async (path: string) => !denied.has(path)),
        requireDriveDriver: vi.fn(async (_user: string, id: string, path: string) => {
            if (denied.has(path)) throw new DriveAccessError("no");
            return driverFor(id);
        })
    };
});
vi.mock("@polaris/db", () => ({
    prisma: {
        storageConnection: { findUnique: vi.fn(async () => ({ ownerId })) },
        driveItemMeta: { findUnique: vi.fn(async () => null) }
    }
}));
vi.mock("sharp", () => ({
    default: () => ({
        metadata: async () => ({ width: 30, height: 20, format: "jpeg", orientation: 6, exif: exifBlock() })
    })
}));

function driverFor(id: string) {
    const tree = trees[id]!;
    return {
        capabilities: { randomRead: true },
        list: vi.fn(async (path: string) => ({ entries: tree[path] ?? [] })),
        stat: vi.fn(async (path: string) => {
            const found = Object.values(tree)
                .flat()
                .find((one) => one.path === path);
            if (!found) throw new Error("missing");
            return found;
        }),
        readStream: vi.fn(async () => new Blob([headBytes]).stream()),
        dispose: vi.fn(async () => undefined)
    };
}

const user = { id: "u1", isAdmin: false } as never;

beforeEach(() => {
    for (const key of Object.keys(trees)) delete trees[key];
    denied.clear();
    locked.length = 0;
    ownerId = null;
    headBytes = new TextEncoder().encode("first line\nsecond line");
});

describe("searchFiles", () => {
    it("walks every drive, skipping denied, locked and reserved folders, and ranks exact names first", async () => {
        trees.a = {
            "": [
                entry("docs", "dir"),
                entry("secret", "dir"),
                entry("vault", "dir"),
                entry(".polaris", "dir"),
                entry("old-report.pdf")
            ],
            docs: [entry("docs/report.pdf"), entry("docs/deep", "dir")],
            "docs/deep": [entry("docs/deep/report-2026.pdf")],
            secret: [entry("secret/report.pdf")],
            vault: [entry("vault/report.pdf")],
            ".polaris": [entry(".polaris/report.pdf")]
        };
        trees.b = { "": [entry("report.txt")] };
        denied.add("secret");
        locked.push("vault");
        const { searchFiles } = await import("@/lib/search/file-search");
        const page = await searchFiles(user, "report");
        expect(page.hits.map((hit) => `${hit.connectionId}:${hit.path}`)).toEqual([
            "b:report.txt",
            "a:docs/report.pdf",
            "a:docs/deep/report-2026.pdf",
            "a:old-report.pdf"
        ]);
        expect(page.next).toBeNull();
        expect(page.hits[0]!.connectionName).toBe("Drive b");
    });

    it("pages one ranked list, and walks nothing for an empty term", async () => {
        trees.a = { "": Array.from({ length: 45 }, (_, index) => entry(`photo-${String(index).padStart(2, "0")}.jpg`)) };
        const { searchFiles } = await import("@/lib/search/file-search");
        const first = await searchFiles(user, "photo");
        expect(first.hits).toHaveLength(20);
        expect(first.next).toBe(20);
        const last = await searchFiles(user, "photo", 40);
        expect(last.hits.map((hit) => hit.name)).toEqual([
            "photo-40.jpg",
            "photo-41.jpg",
            "photo-42.jpg",
            "photo-43.jpg",
            "photo-44.jpg"
        ]);
        expect(last.next).toBeNull();
        expect((await searchFiles(user, "   ")).hits).toEqual([]);
    });

    it("matches Drive's own syntax, such as an extension glob", async () => {
        trees.a = { "": [entry("a.pdf"), entry("b.txt"), entry("c.PDF")] };
        const { searchFiles } = await import("@/lib/search/file-search");
        const page = await searchFiles(user, "*.pdf");
        expect(page.hits.map((hit) => hit.name).sort()).toEqual(["a.pdf", "c.PDF"]);
    });
});

describe("fileDetails", () => {
    it("reads dimensions upright and EXIF, and hides the position from somebody who does not own it", async () => {
        trees.a = { "": [entry("beach.jpg")] };
        const { fileDetails } = await import("@/lib/search/file-details");
        const details = await fileDetails("u1", { connectionId: "a", path: "beach.jpg" });
        // Orientation 6 is a picture stored on its side.
        expect(details.image).toEqual({ width: 20, height: 30, format: "jpeg" });
        expect(details.exif).toEqual({ make: "Canon", taken: "2026-07-01 12:30:00" });
        expect(details.gpsHidden).toBe(true);
    });

    it("shows the position to the owner of the drive", async () => {
        trees[OWNED] = { "": [entry("beach.jpg")] };
        ownerId = "u1";
        const { fileDetails } = await import("@/lib/search/file-details");
        const details = await fileDetails("u1", { connectionId: OWNED, path: "beach.jpg" });
        expect(details.gpsHidden).toBe(false);
        expect(details.exif?.gps?.latitude).toBeCloseTo(40.5);
        expect(details.exif?.gps?.longitude).toBeCloseTo(-3.75);
    });

    it("gives the listing's facts only when the file cannot be downloaded, and a text file's opening lines", async () => {
        trees.a = { "": [entry("beach.jpg"), entry("notes.txt")] };
        denied.add("download:beach.jpg");
        const { fileDetails } = await import("@/lib/search/file-details");
        const picture = await fileDetails("u1", { connectionId: "a", path: "beach.jpg" });
        expect(picture.image).toBeUndefined();
        expect(picture.exif).toBeUndefined();
        const text = await fileDetails("u1", { connectionId: "a", path: "notes.txt" });
        expect(text.excerpt).toBe("first line\nsecond line");
    });

    it("refuses a file the reader cannot see", async () => {
        trees.a = { "": [entry("beach.jpg")] };
        denied.add("beach.jpg");
        const { fileDetails, FileDetailsRefusal } = await import("@/lib/search/file-details");
        await expect(fileDetails("u1", { connectionId: "a", path: "beach.jpg" })).rejects.toBeInstanceOf(
            FileDetailsRefusal
        );
    });

    it("leaves a binary file without an excerpt", async () => {
        const { textExcerpt } = await import("@/lib/search/file-details");
        expect(textExcerpt(new Uint8Array([0x50, 0x4b, 0x00, 0x03]))).toBeUndefined();
    });
});

describe("readExif", () => {
    it("answers nothing for a block that is not EXIF, and never throws on garbage", async () => {
        const { readExif } = await import("@/lib/drive/exif");
        expect(readExif(undefined)).toEqual({});
        expect(readExif(new Uint8Array(64).fill(0xff))).toEqual({});
        expect(() => readExif(exifBlock().slice(0, 40))).not.toThrow();
        expect(() => readExif(exifBlock().slice(0, 230))).not.toThrow();
    });
});
