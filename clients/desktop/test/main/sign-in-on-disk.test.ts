import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { keepSignInOnDisk, SETTLE_MS } from "../../src/main/sign-in-on-disk";

describe("keeping the sign-in on the disk", () => {
    beforeEach(() => void vi.useFakeTimers());
    afterEach(() => void vi.useRealTimers());

    function jar() {
        let changed: (event: unknown, cookie: { name: string }) => void = () => undefined;
        const flushStore = vi.fn(async () => undefined);
        const on = vi.fn((_name: string, listener: typeof changed) => void (changed = listener));
        const write = keepSignInOnDisk({ on, flushStore } as never);
        return { flushStore, write, change: (name: string) => changed({}, { name }) };
    }

    it("writes a renewed session out within a moment, once for one answer", () => {
        const { change, flushStore } = jar();
        change("__Host-polaris.session_rotor");
        change("__Host-polaris.dbsc");
        vi.advanceTimersByTime(SETTLE_MS);
        expect(flushStore).toHaveBeenCalledTimes(1);
        change("polaris.session_token");
        vi.advanceTimersByTime(SETTLE_MS);
        expect(flushStore).toHaveBeenCalledTimes(2);
    });

    it("leaves other sites' cookies to Chromium", () => {
        const { change, flushStore } = jar();
        change("_ga");
        vi.advanceTimersByTime(SETTLE_MS);
        expect(flushStore).not.toHaveBeenCalled();
    });

    it("survives a write that fails", async () => {
        const { write, flushStore } = jar();
        flushStore.mockRejectedValueOnce(new Error("disk full"));
        write();
        await vi.advanceTimersByTimeAsync(0);
        expect(flushStore).toHaveBeenCalledTimes(1);
    });
});
