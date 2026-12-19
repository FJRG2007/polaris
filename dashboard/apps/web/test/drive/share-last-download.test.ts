/**
 * The last download a capped link allows, through the link's real gate.
 *
 * Opening a video spends it, and from then on the link is used up for everybody
 * but the player that spent it: that one still has to read the rest of the file.
 * Nothing but the cap is lifted for it.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@polaris/config", () => ({
    loadEnv: () => ({ POLARIS_AUTH_SECRET: "one-secret-for-every-signature-here" })
}));

const initial = {
    id: "share-1",
    connectionId: "c1",
    path: "Album",
    kind: "public",
    passwordHash: null as string | null,
    allowPreview: true,
    allowDownload: true,
    maxDownloads: 1 as number | null,
    downloadCount: 0,
    expiresAt: null as Date | null,
    revokedAt: null as Date | null,
    allowedCidrs: "[]",
    allowedCountries: "[]",
    allowedContinents: "[]",
    connection: { name: "Drive", orgId: null }
};
let row = { ...initial };
const logged = vi.fn(async (_entry: unknown) => ({}));
vi.mock("@polaris/db", () => ({
    prisma: {
        share: {
            fields: { downloadCount: "downloadCount" },
            findUnique: async () => ({ ...row }),
            updateMany: async () => {
                if (row.maxDownloads !== null && row.downloadCount >= row.maxDownloads) {
                    return { count: 0 };
                }
                row.downloadCount += 1;
                return { count: 1 };
            }
        },
        shareAccessLog: { create: logged }
    }
}));
vi.mock("@polaris/storage", () => ({ decryptSecret: vi.fn(), encryptSecret: vi.fn() }));
vi.mock("@/lib/domain-service", () => ({ sharingBaseUrl: async () => "https://example.test" }));
vi.mock("@/lib/link-visitor", () => ({ linkVisitorId: async () => null, linkVisitorSelect: {} }));
let address = "198.51.100.7";
vi.mock("@/lib/request-context", () => ({
    clientIp: async () => address,
    clientUserAgent: async () => "test",
    hashForLog: (value: string | undefined) => value
}));
vi.mock("@/lib/dymo-service", () => ({ dymoIpAllowed: async () => ({ allowed: true }) }));
vi.mock("@/lib/ip-location", () => ({ geoAllowedForIp: async () => true }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock("@/lib/session", () => ({ guardedUser: async () => null }));

const driver = {
    capabilities: { randomRead: true },
    stat: async () => ({
        kind: "file",
        size: 100n,
        modifiedAt: new Date("2026-10-01T00:00:00.000Z"),
        mime: "video/mp4"
    }),
    readStream: async () =>
        new ReadableStream<Uint8Array>({ start: (controller) => controller.close() }),
    dispose: async () => undefined
};
vi.mock("@/lib/storage-service", () => ({ getDriverForConnection: async () => driver }));

const route = await import("@/app/api/s/[token]/download/route");
const { forgetRangeReads } = await import("@/lib/drive/range-reads");

const read = async (headers: Record<string, string> = {}, query = "&disposition=inline") => {
    const answer = await route.GET(
        new Request(`http://localhost/api/s/t/download?p=Album%2Fclip.mp4${query}`, { headers }),
        { params: Promise.resolve({ token: "t" }) }
    );
    return answer.status;
};

beforeEach(() => {
    row = { ...initial };
    address = "198.51.100.7";
    forgetRangeReads();
    logged.mockClear();
});

describe("a link used up by its last download", () => {
    it("lets the player that spent it read the rest of the file", async () => {
        expect(await read({ range: "bytes=0-" })).toBe(206);
        expect(await read({ range: "bytes=-10" })).toBe(206);
        expect(await read({ range: "bytes=50-" })).toBe(206);
        expect(row.downloadCount).toBe(1);
    });

    it("refuses everybody else, and every other way of reading it", async () => {
        await read({ range: "bytes=0-" });
        expect(await read()).toBe(410);
        expect(await read({ range: "bytes=0-" }, "")).toBe(410);
        expect(await read({ range: "bytes=50-", "if-range": '"old"' })).toBe(410);
        address = "198.51.100.8";
        expect(await read({ range: "bytes=50-" })).toBe(410);
        expect(row.downloadCount).toBe(1);
    });

    it("still closes for the player when the link does", async () => {
        await read({ range: "bytes=0-" });
        row.revokedAt = new Date();
        expect(await read({ range: "bytes=50-" })).toBe(410);
        row.revokedAt = null;
        row.expiresAt = new Date(0);
        expect(await read({ range: "bytes=50-" })).toBe(410);
        row.expiresAt = null;
        row.allowedCidrs = '["203.0.113.0/24"]';
        expect(await read({ range: "bytes=50-" })).toBe(403);
        row.allowedCidrs = "[]";
        row.passwordHash = "hash";
        expect(await read({ range: "bytes=50-" })).toBe(401);
    });
});

describe("a later part of a file on an uncapped link", () => {
    it("is logged once for a visitor who never opened it, and not counted", async () => {
        row.maxDownloads = null;
        expect(await read({ range: "bytes=1-" })).toBe(206);
        await read({ range: "bytes=50-" });
        expect(logged).toHaveBeenCalledTimes(1);
        expect(row.downloadCount).toBe(0);
        await read({ range: "bytes=0-" });
        expect(logged).toHaveBeenCalledTimes(2);
        expect(row.downloadCount).toBe(1);
    });

    it("is neither for a tile taking its frame", async () => {
        row.maxDownloads = null;
        await read({ range: "bytes=50-" }, "&disposition=inline&purpose=thumbnail");
        expect(logged).not.toHaveBeenCalled();
        expect(row.downloadCount).toBe(0);
    });
});
