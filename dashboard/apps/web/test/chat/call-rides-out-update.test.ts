/**
 * A call outlives the dashboard being away.
 *
 * Reported 2026-12-17: updating Polaris from Settings took everybody out of an
 * ongoing call. The media server carries the call, and the dashboard only
 * keeps the seats. What is pinned here is the client half of riding out a
 * dashboard that is gone for a minute and a half: the beat goes to a stable
 * route and never hangs, and the stream is asked for often enough. The hook that
 * does both is driven in `call-hook-rides-out-update.test.tsx`.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { keepSeat } from "@/app/(app)/chat/call-seat";
import { streamRetryDelay } from "@/app/(app)/chat/call-stream";

afterEach(() => {
    vi.unstubAllGlobals();
});

describe("the heartbeat", () => {
    it("goes to a route, not a server action, and cannot hang forever", async () => {
        const fetched = vi.fn(async () => ({ ok: true }) as Response);
        vi.stubGlobal("fetch", fetched);

        await keepSeat("m1", { muted: false, deafened: false, streaming: false });

        const [url, init] = fetched.mock.calls[0] as unknown as [string, RequestInit];
        expect(url).toBe("/api/chat/meetings/m1/seat");
        expect(init.signal).toBeInstanceOf(AbortSignal);
    });

    it("fails on anything but a success, so the next beat tries again", async () => {
        vi.stubGlobal("fetch", async () => ({ ok: false, status: 502 }) as Response);

        await expect(
            keepSeat("m1", { muted: false, deafened: false, streaming: false })
        ).rejects.toThrow("seat 502");
    });
});

describe("opening the call's stream again", () => {
    it("starts quickly, backs off, and never waits more than a few seconds", () => {
        expect(streamRetryDelay(0)).toBe(1_000);
        expect(streamRetryDelay(1)).toBe(2_000);
        expect(streamRetryDelay(2)).toBe(4_000);
        expect(streamRetryDelay(3)).toBe(8_000);
        expect(streamRetryDelay(50)).toBe(8_000);
    });

    it("keeps asking across a dashboard that is away for 90 s", () => {
        let waited = 0;
        let tries = 0;
        while (waited < 90_000) waited += streamRetryDelay(tries++);

        expect(tries).toBeGreaterThan(10);
    });
});
