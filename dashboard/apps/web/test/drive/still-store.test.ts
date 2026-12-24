/**
 * Video frames kept on the device: per account, bounded, expiring, cleared with
 * the account, and silent when the browser has nowhere to keep them.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let account: string | null = "user-1";
vi.mock("@/lib/account-marker", () => ({ currentAccount: () => account }));

class FakeCache {
    readonly entries = new Map<string, Response>();
    async match(request: Request) {
        return this.entries.get(request.url)?.clone();
    }
    async put(request: Request, response: Response) {
        this.entries.delete(request.url);
        this.entries.set(request.url, response);
    }
    async delete(request: Request) {
        return this.entries.delete(request.url);
    }
    async keys() {
        return [...this.entries.keys()].map((url) => new Request(url));
    }
}

const stores = new Map<string, FakeCache>();

const { STILL_CACHE, dropStoredStills, readStoredStill, writeStoredStill } =
    await import("@/lib/drive/still-store");
const { stillFor } = await import("@/lib/drive/video-still");
const { dropStills } = await import("@/lib/drive/video-still");

const STILL = "data:image/webp;base64,AAAA";

beforeEach(() => {
    account = "user-1";
    stores.clear();
    dropStills();
    vi.stubGlobal("location", new URL("https://polaris.test/drive"));
    vi.stubGlobal("caches", {
        open: async (name: string) => {
            if (!stores.has(name)) stores.set(name, new FakeCache());
            return stores.get(name);
        },
        delete: async (name: string) => stores.delete(name)
    });
});

afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
});

describe("frames kept on the device", () => {
    it("come back after the page was gone", async () => {
        await writeStoredStill("1-10|/a.mp4", STILL);
        expect(await readStoredStill("1-10|/a.mp4")).toBe(STILL);
    });

    it("are not read by another account", async () => {
        await writeStoredStill("1-10|/a.mp4", STILL);
        account = "user-2";
        expect(await readStoredStill("1-10|/a.mp4")).toBeNull();
    });

    it("are not kept when no account is known", async () => {
        account = null;
        await writeStoredStill("1-10|/a.mp4", STILL);
        expect(stores.get(STILL_CACHE)?.entries.size ?? 0).toBe(0);
    });

    it("are a different one when the version changes", async () => {
        await writeStoredStill("1-10|/a.mp4", STILL);
        expect(await readStoredStill("2-10|/a.mp4")).toBeNull();
    });

    it("expire", async () => {
        vi.useFakeTimers();
        await writeStoredStill("1-10|/a.mp4", STILL);
        vi.advanceTimersByTime(8 * 24 * 60 * 60 * 1000);
        expect(await readStoredStill("1-10|/a.mp4")).toBeNull();
    });

    it("are not kept when one is far bigger than a tile", async () => {
        await writeStoredStill("1-10|/a.mp4", `data:image/webp;base64,${"A".repeat(70_000)}`);
        expect(stores.get(STILL_CACHE)?.entries.size ?? 0).toBe(0);
    });

    it("are dropped oldest first once there are too many", async () => {
        for (let index = 0; index < 540; index += 1)
            await writeStoredStill(`v|/${index}.mp4`, STILL);
        const kept = stores.get(STILL_CACHE)?.entries.size ?? 0;
        expect(kept).toBeLessThanOrEqual(520);
        expect(await readStoredStill("v|/0.mp4")).toBeNull();
        expect(await readStoredStill("v|/539.mp4")).toBe(STILL);
    });

    it("are swept by the first one a page keeps", async () => {
        const cache = new FakeCache();
        stores.set(STILL_CACHE, cache);
        const stored = (url: string, at: number) =>
            cache.put(
                new Request(`https://polaris.test/${url}`),
                new Response(STILL, { headers: { "x-stored-at": String(at) } })
            );
        for (let index = 0; index < 40; index += 1) await stored(`old-${index}`, 0);
        for (let index = 0; index < 490; index += 1) await stored(`new-${index}`, Date.now());
        vi.resetModules();
        const page = await import("@/lib/drive/still-store");
        await page.writeStoredStill("1-10|/a.mp4", STILL);
        expect(cache.entries.size).toBe(491);
        expect(await page.readStoredStill("1-10|/a.mp4")).toBe(STILL);
    });

    it("are all gone when the account is forgotten", async () => {
        await writeStoredStill("1-10|/a.mp4", STILL);
        await dropStoredStills();
        expect(await readStoredStill("1-10|/a.mp4")).toBeNull();
    });

    it("fall back to nothing when the browser has no Cache Storage", async () => {
        vi.stubGlobal("caches", undefined);
        await expect(writeStoredStill("1-10|/a.mp4", STILL)).resolves.toBeUndefined();
        expect(await readStoredStill("1-10|/a.mp4")).toBeNull();
    });

    it("fall back to nothing when the store throws", async () => {
        vi.stubGlobal("caches", {
            open: async () => {
                throw new Error("quota");
            }
        });
        await expect(writeStoredStill("1-10|/a.mp4", STILL)).resolves.toBeUndefined();
        expect(await readStoredStill("1-10|/a.mp4")).toBeNull();
    });
});

describe("a frame asked for with a store", () => {
    it("is read from the device without being drawn", async () => {
        const draw = vi.fn(async () => "data:image/webp;base64,NEW");
        const got = await stillFor("k1", draw, {
            read: async () => STILL,
            write: async () => undefined
        });
        expect(got).toBe(STILL);
        expect(draw).not.toHaveBeenCalled();
    });

    it("is drawn and then written when the device has none", async () => {
        const write = vi.fn(async () => undefined);
        await stillFor("k2", async () => STILL, { read: async () => null, write });
        expect(write).toHaveBeenCalledWith(STILL);
    });

    it("still draws when the store cannot be read", async () => {
        const got = await stillFor("k3", async () => STILL, {
            read: async () => {
                throw new Error("blocked");
            },
            write: async () => undefined
        });
        expect(got).toBe(STILL);
    });
});
