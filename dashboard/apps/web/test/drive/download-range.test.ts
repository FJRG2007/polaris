/**
 * Seeking in a video served from Drive.
 *
 * The route is run for real over a driver that holds actual bytes and honors a
 * range the way the local, SFTP and S3 drivers do, so what is asserted is the
 * bytes that come back, not only the status.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const BYTES = Uint8Array.from({ length: 1000 }, (_, index) => index % 251);
const MODIFIED = new Date("2026-12-01T10:00:00.000Z");
const recordAudit = vi.fn(async (_entry: unknown): Promise<undefined> => undefined);
const readStream = vi.fn(async (_path: string, range?: { start: number; end?: number }) => {
    const slice = range ? BYTES.slice(range.start, (range.end ?? BYTES.length - 1) + 1) : BYTES;
    return new ReadableStream<Uint8Array>({
        start(controller) {
            controller.enqueue(slice);
            controller.close();
        }
    });
});

vi.mock("@/lib/api-session", () => ({ apiUser: async () => ({ id: "reader-1", isAdmin: false }) }));
vi.mock("@/lib/session", () => ({ sessionCan: async () => true }));
vi.mock("@/lib/audit-service", () => ({ recordAudit: (entry: unknown) => recordAudit(entry) }));
vi.mock("@/lib/download-ticket", () => ({
    downloadTicketCookie: () => "",
    validDownloadTicket: () => false
}));
const stat = vi.fn(async () => ({
    kind: "file",
    size: BigInt(BYTES.length),
    modifiedAt: MODIFIED,
    mime: "video/mp4"
}));
let refused = false;

vi.mock("@/lib/drive-authz", () => {
    class DriveAccessError extends Error {}
    return {
        DriveAccessError,
        DriveLockedError: class extends Error {},
        underLock: async () => false,
        requireDriveDriver: async () => {
            if (refused) throw new DriveAccessError();
            return driverOf();
        }
    };
});

function driverOf() {
    return {
        capabilities: { randomRead: true },
        stat,
        readStream: (path: string, range?: { start: number; end?: number }) =>
            readStream(path, range),
        dispose: async () => undefined
    };
}

const route = await import("../../src/app/api/drive/download/route");
const { forgetRangeReads } = await import("../../src/lib/drive/range-reads");

function play(headers: Record<string, string> = {}): Promise<Response> {
    return route.GET(
        new Request(
            "https://polaris.test/api/drive/download?c=conn-1&p=clip.mp4&disposition=inline",
            { headers }
        )
    );
}

async function bodyOf(answer: Response): Promise<Uint8Array> {
    return new Uint8Array(await answer.arrayBuffer());
}

beforeEach(() => {
    refused = false;
    forgetRangeReads();
    stat.mockClear();
    readStream.mockClear();
    recordAudit.mockClear();
});

describe("a range of a drive file", () => {
    it("answers a seek with exactly the bytes from there", async () => {
        const answer = await play({ range: "bytes=900-" });
        expect(answer.status).toBe(206);
        expect(answer.headers.get("content-range")).toBe("bytes 900-999/1000");
        expect(answer.headers.get("content-length")).toBe("100");
        expect(answer.headers.get("accept-ranges")).toBe("bytes");
        expect(await bodyOf(answer)).toEqual(BYTES.slice(900));
        expect(readStream).toHaveBeenCalledWith("clip.mp4", { start: 900, end: 999 });
    });

    it("answers the last bytes, which is where a phone recording keeps its index", async () => {
        const answer = await play({ range: "bytes=-50" });
        expect(answer.status).toBe(206);
        expect(answer.headers.get("content-range")).toBe("bytes 950-999/1000");
        expect(await bodyOf(answer)).toEqual(BYTES.slice(950));
    });

    it("clamps an end past the file to the file", async () => {
        const answer = await play({ range: "bytes=990-99999" });
        expect(answer.status).toBe(206);
        expect(answer.headers.get("content-range")).toBe("bytes 990-999/1000");
        expect(answer.headers.get("content-length")).toBe("10");
        expect(await bodyOf(answer)).toEqual(BYTES.slice(990));
    });

    it("answers a range that starts after the end with 416 and the size", async () => {
        const answer = await play({ range: "bytes=1000-" });
        expect(answer.status).toBe(416);
        expect(answer.headers.get("content-range")).toBe("bytes */1000");
        expect(readStream).not.toHaveBeenCalled();
    });

    it("gives the whole file, as 200, when no range is asked", async () => {
        const answer = await play();
        expect(answer.status).toBe(200);
        expect(answer.headers.get("content-length")).toBe("1000");
        expect(await bodyOf(answer)).toEqual(BYTES);
    });

    it("honors If-Range while the file is the one the player holds", async () => {
        const first = await play();
        const same = await play({
            range: "bytes=10-19",
            "if-range": first.headers.get("etag") ?? ""
        });
        expect(same.status).toBe(206);
        const dated = await play({
            range: "bytes=10-19",
            "if-range": first.headers.get("last-modified") ?? ""
        });
        expect(dated.status).toBe(206);
    });

    it("gives the whole file when If-Range names a version that is gone", async () => {
        const answer = await play({ range: "bytes=10-19", "if-range": '"old"' });
        expect(answer.status).toBe(200);
        expect(await bodyOf(answer)).toEqual(BYTES);
    });

    it("never lets a browser reuse an answer without asking", async () => {
        const whole = await play();
        const part = await play({ range: "bytes=10-19" });
        expect(whole.headers.get("cache-control")).toBe("private, no-cache");
        expect(part.headers.get("cache-control")).toBe("private, no-cache");
    });

    it("gives the new file to a player resuming one replaced a moment ago", async () => {
        const first = await play({ range: "bytes=0-" });
        stat.mockResolvedValueOnce({
            kind: "file",
            size: 1000n,
            modifiedAt: new Date("2026-12-02T10:00:00.000Z"),
            mime: "video/mp4"
        });
        const answer = await play({
            range: "bytes=10-19",
            "if-range": first.headers.get("etag") ?? ""
        });
        expect(answer.status).toBe(200);
        expect(answer.headers.get("etag")).not.toBe(first.headers.get("etag"));
    });

    it("does not wait for the record of a seek before opening the file", async () => {
        let release: () => void = () => undefined;
        recordAudit.mockImplementationOnce(
            () => new Promise<undefined>((done) => (release = () => done(undefined)))
        );
        const answer = await play({ range: "bytes=500-" });
        expect(answer.status).toBe(206);
        release();
    });

    it("asks the storage for the file's stat once for a run of seeks", async () => {
        await play({ range: "bytes=0-" });
        await play({ range: "bytes=500-" });
        await play({ range: "bytes=700-" });
        expect(stat).toHaveBeenCalledTimes(1);
        await play();
        expect(stat).toHaveBeenCalledTimes(2);
    });

    it("refuses the next seek of somebody whose access was withdrawn", async () => {
        expect((await play({ range: "bytes=0-" })).status).toBe(206);
        refused = true;
        const answer = await play({ range: "bytes=500-" });
        expect(answer.status).toBe(403);
        expect(readStream).toHaveBeenCalledTimes(1);
    });
});
