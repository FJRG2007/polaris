/**
 * A share never waits forever, and one the server never received is told apart
 * from one that is flowing (BUG-0493).
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import {
    SHARE_STEP_MS,
    ShareStartError,
    shareMedia,
    withinStep
} from "../../src/app/(app)/chat/call-share-start";

const sender = (...reports: Record<string, unknown>[]) => ({
    getStats: async () => new Map(reports.map((report, index) => [index, report]))
});

afterEach(() => vi.useRealTimers());

describe("withinStep", () => {
    it("fails a step that never answers, naming it, and closes a late answer", async () => {
        vi.useFakeTimers();
        let answer: (value: string) => void = () => undefined;
        const late = vi.fn();
        const run = withinStep("capture", new Promise<string>((resolve) => (answer = resolve)), late);
        const failed = expect(run).rejects.toMatchObject({ step: "capture" });
        await vi.advanceTimersByTimeAsync(SHARE_STEP_MS.capture);
        await failed;
        await expect(run).rejects.toBeInstanceOf(ShareStartError);
        answer("stream");
        await vi.advanceTimersByTimeAsync(0);
        expect(late).toHaveBeenCalledWith("stream");
    });

    it("hands back an answer in time and a refusal as it was", async () => {
        await expect(withinStep("publish", Promise.resolve(1))).resolves.toBe(1);
        const refusal = new Error("no");
        await expect(withinStep("publish", Promise.reject(refusal))).rejects.toBe(refusal);
    });
});

describe("shareMedia", () => {
    const run = async (value: Parameters<typeof shareMedia>[0]) => {
        vi.useFakeTimers();
        const result = shareMedia(value, 3_000);
        await vi.advanceTimersByTimeAsync(5_000);
        return result;
    };

    it("is received once the server reports on it", async () => {
        const flowing = sender({ type: "outbound-rtp", framesEncoded: 3 }, { type: "remote-inbound-rtp" });
        await expect(run(flowing)).resolves.toBe("received");
    });

    it("tells nothing captured apart from nothing arriving", async () => {
        await expect(run(sender({ type: "outbound-rtp", framesEncoded: 0 }))).resolves.toBe("no-frames");
        await expect(run(sender({ type: "outbound-rtp", framesEncoded: 90 }))).resolves.toBe("not-received");
    });

    it("never fails a share it cannot tell about", async () => {
        await expect(run(undefined)).resolves.toBe("unknown");
        await expect(run(sender())).resolves.toBe("unknown");
        await expect(run({ getStats: () => new Promise<never>(() => undefined) })).resolves.toBe("unknown");
    });
});
