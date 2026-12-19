/**
 * What a public link spends on one playback of a video.
 *
 * A player opens a file and seeks, and each seek is a range request. A capped
 * link must not be used up by one drag of the bar, and a `Range` header must not
 * be a way to get downloads the cap would refuse.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@polaris/config", () => ({
    loadEnv: () => ({ POLARIS_AUTH_SECRET: "one-secret-for-every-signature-here" })
}));
vi.mock("@polaris/db", () => ({ prisma: {} }));
vi.mock("@polaris/storage", () => ({ decryptSecret: vi.fn(), encryptSecret: vi.fn() }));
vi.mock("@/lib/domain-service", () => ({ sharingBaseUrl: async () => "https://example.test" }));
vi.mock("@/lib/link-visitor", () => ({ linkVisitorId: async () => null, linkVisitorSelect: {} }));

let share = {
    id: "s1",
    path: "Album",
    connectionId: "c1",
    allowPreview: true,
    allowDownload: true,
    maxDownloads: 3 as number | null
};
let visitor = "ip-1";
vi.mock("@/lib/share-access", () => ({
    gateShareRequest: async () => ({
        ok: true as const,
        share,
        ip: "198.51.100.7",
        ipHash: visitor,
        userAgentHash: "ua"
    })
}));

const registerDownload = vi.fn(async () => true);
const logShareAccess = vi.fn(async () => undefined);
vi.mock("@/lib/share-service", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/share-service")>()),
    registerDownload,
    logShareAccess
}));

const driver = {
    capabilities: { randomRead: true },
    stat: vi.fn(async () => ({
        kind: "file",
        size: 100n,
        modifiedAt: new Date("2026-10-01T00:00:00.000Z"),
        mime: "video/mp4"
    })),
    readStream: vi.fn(
        async () => new ReadableStream<Uint8Array>({ start: (controller) => controller.close() })
    ),
    dispose: vi.fn(async () => undefined)
};
vi.mock("@/lib/storage-service", () => ({ getDriverForConnection: async () => driver }));

const route = await import("../../src/app/api/s/[token]/download/route");
const { forgetRangeReads } = await import("../../src/lib/drive/range-reads");

const params = { params: Promise.resolve({ token: "t" }) };
const get = (query: string, range?: string) =>
    route.GET(
        new Request(`http://localhost/api/s/t/download?p=Album%2Fclip.mp4${query}`, {
            headers: range ? { range } : {}
        }),
        params
    );
const preview = (range?: string) => get("&disposition=inline", range);

beforeEach(() => {
    share = { ...share, maxDownloads: 3 };
    visitor = "ip-1";
    forgetRangeReads();
    vi.clearAllMocks();
});

describe("a capped link and one playback", () => {
    it("spends one download for the open and every seek after it", async () => {
        await preview("bytes=0-");
        await preview("bytes=50-");
        await preview("bytes=-10");
        await preview("bytes=0-");
        expect(registerDownload).toHaveBeenCalledTimes(1);
    });

    it("never lets a browser reuse an answer without asking", async () => {
        for (const range of [undefined, "bytes=5-"]) {
            const answer = await preview(range);
            expect(answer.headers.get("cache-control")).toBe("private, no-cache");
        }
    });

    it("counts a request without a range every time", async () => {
        await preview();
        await preview();
        expect(registerDownload).toHaveBeenCalledTimes(2);
    });

    it("does not excuse a range from a visitor who has not played it", async () => {
        await preview("bytes=0-");
        visitor = "ip-2";
        await preview("bytes=50-");
        expect(registerDownload).toHaveBeenCalledTimes(2);
    });

    it("counts every attachment, ranged or not", async () => {
        await get("", "bytes=0-");
        await get("", "bytes=50-");
        expect(registerDownload).toHaveBeenCalledTimes(2);
    });

    it("refuses once the cap is spent, whatever the header says", async () => {
        registerDownload.mockResolvedValueOnce(false);
        expect((await preview("bytes=50-")).status).toBe(410);
    });
});

describe("an uncapped link", () => {
    it("counts the open, not the seeks", async () => {
        share = { ...share, maxDownloads: null };
        await preview("bytes=0-");
        await preview("bytes=50-");
        await preview("bytes=70-");
        expect(registerDownload).toHaveBeenCalledTimes(1);
    });
});
