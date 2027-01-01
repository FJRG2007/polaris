// @vitest-environment jsdom
/** A chat opened while it is still answering keeps its queued messages until it is done. */

import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useReleaseOnceAnswered } from "@/components/polar/polar-runs";

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

describe("useReleaseOnceAnswered", () => {
    it("releases only once the server no longer runs the chat", async () => {
        vi.useFakeTimers();
        let state = "running";
        vi.stubGlobal("fetch", async () =>
            Response.json({ runs: [{ threadId: "t1", state, unread: false, startedAt: 1 }] })
        );
        const release = vi.fn();
        renderHook(() => useReleaseOnceAnswered("t1", release));
        await vi.advanceTimersByTimeAsync(3_000);
        expect(release).not.toHaveBeenCalled();
        state = "done";
        await vi.advanceTimersByTimeAsync(3_000);
        expect(release).toHaveBeenCalledOnce();
    });
});
