import { LOOK_MS, WAIT_MS, waitForVault } from "@/lib/wait-for-vault";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("a bar waiting for the vault", () => {
    it("asks without anybody pressing its button, and stops once answered", async () => {
        const look = vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true);
        waitForVault(look);
        await vi.advanceTimersByTimeAsync(LOOK_MS * 5);
        expect(look).toHaveBeenCalledTimes(2);
    });

    it("gives up with what the worker was holding", async () => {
        const look = vi.fn().mockResolvedValue(false);
        waitForVault(look);
        await vi.advanceTimersByTimeAsync(WAIT_MS + LOOK_MS * 2);
        const asked = look.mock.calls.length;
        await vi.advanceTimersByTimeAsync(LOOK_MS * 5);
        expect(look).toHaveBeenCalledTimes(asked);
    });
});
