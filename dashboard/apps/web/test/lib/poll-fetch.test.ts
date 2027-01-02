/**
 * A timed read survives the connection changing under it: the browser cuts the
 * request, and it is asked again instead of showing a failure.
 */

import { readPoll, sendAction } from "@/lib/poll-fetch";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const cut = () => Promise.reject(new TypeError("Failed to fetch"));
const answer = () => Promise.resolve(Response.json({ value: "here" }));

beforeEach(() => {
    vi.useFakeTimers();
});

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

describe("readPoll", () => {
    it("asks again when the network cut the read", async () => {
        const ask = vi.fn(answer).mockImplementationOnce(cut).mockImplementationOnce(cut);
        const read = readPoll("/api/thing", {}, undefined, ask);
        await vi.runAllTimersAsync();
        expect(await read).toBe("here");
        expect(ask).toHaveBeenCalledTimes(3);
    });

    it("gives up after the third cut", async () => {
        const ask = vi.fn(cut);
        const read = readPoll("/api/thing", {}, undefined, ask).catch((error: unknown) => error);
        await vi.runAllTimersAsync();
        expect(await read).toBeInstanceOf(TypeError);
        expect(ask).toHaveBeenCalledTimes(3);
    });

    it("takes a refusal as the answer it is", async () => {
        const ask = vi.fn(async () => new Response(null, { status: 403 }));
        await expect(readPoll("/api/thing", {}, undefined, ask)).rejects.toThrow("403");
        expect(ask).toHaveBeenCalledOnce();
    });

    it("stops asking once the page that wanted it is gone", async () => {
        const page = new AbortController();
        const ask = vi.fn(cut);
        const read = readPoll("/api/thing", {}, page.signal, ask).catch((error: unknown) => error);
        page.abort();
        await vi.runAllTimersAsync();
        await read;
        expect(ask).toHaveBeenCalledOnce();
    });
});

describe("sendAction", () => {
    it("never sends a write twice", async () => {
        const fetched = vi.fn(cut);
        vi.stubGlobal("fetch", fetched);
        await expect(sendAction("/api/thing", {})).rejects.toThrow(TypeError);
        expect(fetched).toHaveBeenCalledOnce();
    });
});
