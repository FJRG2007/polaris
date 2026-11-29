import * as core from "@polaris/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** The published catalogue, a day newer than the bundled one. */
const PUBLISHED: core.ModelCatalogue = { ...core.BUNDLED_MODEL_CATALOGUE, updated: "9999-12-31" };
const HOUR = 60 * 60_000;
/** A real clock reading: the module's retry window counts from zero. */
const T = Date.now();

const request = vi.fn();

/** A fresh copy of the module, so its in-memory cache starts empty. */
async function load() {
    vi.resetModules();
    vi.doMock("@/lib/safe-fetch", () => ({
        configuredRequest: request,
        readCapped: async (response: Response) => new Uint8Array(await response.arrayBuffer())
    }));
    return import("@/lib/polar/local-models/model-catalogue");
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => request.mockReset());
afterEach(() => vi.doUnmock("@/lib/safe-fetch"));

describe("modelCatalogue background refresh", { timeout: 60_000 }, () => {
    it("answers with the bundled copy at once, then with the published one once read", async () => {
        let release: (response: Response) => void = () => undefined;
        request.mockReturnValue(new Promise<Response>((resolve) => (release = resolve)));
        const { modelCatalogue } = await load();

        expect(modelCatalogue(T + 0).updated).toBe(core.BUNDLED_MODEL_CATALOGUE.updated);
        // A second screen while the read is in flight starts no second read.
        expect(modelCatalogue(T + 1).updated).toBe(core.BUNDLED_MODEL_CATALOGUE.updated);
        expect(request).toHaveBeenCalledTimes(1);
        expect(request.mock.calls[0]![0]).toBe(core.LOCAL_MODEL_CATALOGUE_URL);
        expect(request.mock.calls[0]![2]).toEqual({ allowPrivate: false });

        release(Response.json(PUBLISHED));
        await flush();
        expect(modelCatalogue(T + 2).updated).toBe("9999-12-31");
        expect(request).toHaveBeenCalledTimes(1);
    });

    it("reads again only once the held copy is an hour old", async () => {
        request.mockResolvedValue(Response.json(PUBLISHED));
        const { modelCatalogue } = await load();
        modelCatalogue(T + 0);
        await flush();
        const heldAt = Date.now();
        modelCatalogue(heldAt + HOUR - 1000);
        expect(request).toHaveBeenCalledTimes(1);
        request.mockResolvedValue(Response.json(PUBLISHED));
        modelCatalogue(heldAt + HOUR + 1000);
        expect(request).toHaveBeenCalledTimes(2);
    });

    it("keeps the bundled copy when the read fails, and waits five minutes before the next", async () => {
        request.mockResolvedValue(new Response("nope", { status: 503 }));
        const { modelCatalogue } = await load();
        expect(modelCatalogue(T + 0).updated).toBe(core.BUNDLED_MODEL_CATALOGUE.updated);
        await flush();
        const failedAt = Date.now();
        expect(modelCatalogue(failedAt + 60_000).updated).toBe(core.BUNDLED_MODEL_CATALOGUE.updated);
        expect(request).toHaveBeenCalledTimes(1);
        modelCatalogue(failedAt + 5 * 60_000 + 1000);
        expect(request).toHaveBeenCalledTimes(2);
    });

    it("never lets an invalid or older published copy replace the bundled one", async () => {
        request.mockResolvedValueOnce(Response.json({ version: 2 }));
        const first = await load();
        first.modelCatalogue(T + 0);
        await flush();
        expect(first.modelCatalogue(T + 1).updated).toBe(core.BUNDLED_MODEL_CATALOGUE.updated);

        request.mockResolvedValueOnce(Response.json({ ...PUBLISHED, updated: "2000-01-01" }));
        const second = await load();
        second.modelCatalogue(T + 0);
        await flush();
        expect(second.modelCatalogue(T + 1).updated).toBe(core.BUNDLED_MODEL_CATALOGUE.updated);
    });

    it("treats a thrown read as a failed one", async () => {
        // The body read throws, as a connection cut mid-download does.
        request.mockResolvedValue({ ok: true, arrayBuffer: () => Promise.reject(new Error("offline")) });
        const { modelCatalogue } = await load();
        expect(modelCatalogue(T + 0).updated).toBe(core.BUNDLED_MODEL_CATALOGUE.updated);
        await flush();
        expect(modelCatalogue(T + 1).updated).toBe(core.BUNDLED_MODEL_CATALOGUE.updated);
    });
});
