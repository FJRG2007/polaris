/**
 * Hugging Face is read server-side only, cached, with a failure remembered for
 * a minute rather than asked again, one read shared by everybody asking at
 * once, and a limit per person and for the whole deployment.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const limits = vi.hoisted(() => ({ ok: true }));
vi.mock("@/lib/rate-limit-service", () => ({ rateLimit: vi.fn(async () => ({ ok: limits.ok, retryAfterMs: 0 })) }));
vi.mock("@/lib/safe-fetch", () => ({
    configuredRequest: vi.fn(),
    readCapped: async (response: Response) => new Uint8Array(await response.arrayBuffer())
}));

import * as service from "@/lib/polar/local-models/hf-service";

const NOW = Date.parse("2026-11-30T12:00:00Z");

function answering(status: number, body: unknown) {
    return vi.fn(async (address: string, _init: unknown, options: { allowPrivate: boolean }) => {
        expect(options.allowPrivate).toBe(false);
        expect(address.startsWith("https://huggingface.co/api/")).toBe(true);
        return new Response(JSON.stringify(body), { status });
    });
}

beforeEach(() => {
    service.resetHfCache();
    limits.ok = true;
});

describe("searchHf", () => {
    it("asks the Hub once for the same query, whoever asks", async () => {
        const request = answering(200, [{ id: "bartowski/Qwen3-8B-GGUF", downloads: 5 }]);
        const first = await service.searchHf("u1", { query: "Qwen3", format: "gguf" }, request as never, NOW);
        const second = await service.searchHf("u2", { query: "qwen3 ", format: "gguf" }, request as never, NOW + 1000);
        expect(first).toEqual(second);
        expect(Array.isArray(first) && first[0]!.id).toBe("bartowski/Qwen3-8B-GGUF");
        expect(request).toHaveBeenCalledTimes(1);
    });

    it("shares one read between callers asking at the same moment", async () => {
        const request = answering(200, []);
        await Promise.all([1, 2, 3].map((n) => service.searchHf(`u${n}`, { query: "gemma" }, request as never, NOW)));
        expect(request).toHaveBeenCalledTimes(1);
    });

    it("asks again once the answer is old", async () => {
        const request = answering(200, []);
        await service.searchHf("u1", { query: "x" }, request as never, NOW);
        await service.searchHf("u1", { query: "x" }, request as never, NOW + 11 * 60_000);
        expect(request).toHaveBeenCalledTimes(2);
    });

    it("remembers a failure for a minute rather than asking again", async () => {
        const request = answering(500, {});
        expect(await service.searchHf("u1", { query: "y" }, request as never, NOW)).toBe("unavailable");
        expect(await service.searchHf("u1", { query: "y" }, request as never, NOW + 30_000)).toBe("unavailable");
        expect(request).toHaveBeenCalledTimes(1);
        await service.searchHf("u1", { query: "y" }, request as never, NOW + 61_000);
        expect(request).toHaveBeenCalledTimes(2);
    });

    it("does not remember the Hub's own rate limit, and refuses past the person's", async () => {
        const limited = answering(429, {});
        expect(await service.searchHf("u1", { query: "z" }, limited as never, NOW)).toBe("rate-limited");
        expect(await service.searchHf("u1", { query: "z" }, limited as never, NOW + 1)).toBe("rate-limited");
        expect(limited).toHaveBeenCalledTimes(2);
        limits.ok = false;
        const request = answering(200, []);
        expect(await service.searchHf("u1", { query: "other" }, request as never, NOW)).toBe("rate-limited");
        expect(request).not.toHaveBeenCalled();
    });

    it("stops the whole deployment past its ceiling", async () => {
        const request = answering(200, []);
        for (let n = 0; n < service.PER_DEPLOYMENT.limit; n += 1) await service.searchHf("u1", { query: `q${n}` }, request as never, NOW);
        expect(await service.searchHf("u1", { query: "one more" }, request as never, NOW)).toBe("rate-limited");
        expect(request).toHaveBeenCalledTimes(service.PER_DEPLOYMENT.limit);
    });
});

describe("hfRepo", () => {
    it("never builds an address for an id that is not a repository", async () => {
        const request = answering(200, {});
        expect(await service.hfRepo("u1", "../../admin", "gguf", request as never, NOW)).toBe("not-found");
        expect(request).not.toHaveBeenCalled();
    });

    it("reads one repository, and a gated or missing one as not found", async () => {
        const ok = answering(200, { id: "a/b-GGUF", siblings: [{ rfilename: "b-Q4_K_M.gguf", size: 10 }] });
        const repo = await service.hfRepo("u1", "a/b-GGUF", "gguf", ok as never, NOW);
        expect(typeof repo === "object" && repo.quants.map((quant) => quant.quant)).toEqual(["Q4_K_M"]);
        expect(await service.hfRepo("u1", "a/gated", "gguf", answering(401, {}) as never, NOW)).toBe("not-found");
    });
});
