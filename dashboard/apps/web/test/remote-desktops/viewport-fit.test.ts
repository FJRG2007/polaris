/**
 * Pins the remote resolution the session screen asks for when the stage
 * changes size, and that it asks once the size has settled, not on every step.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as fit from "@polaris-app/remote-desktops/src/screens/viewport-fit";

describe("remote size", () => {
    it("rounds down to even dimensions", () => {
        expect(fit.remoteSize(1281, 721)).toEqual({ width: 1280, height: 720 });
    });

    it("never goes below the minimum, as on a phone held upright", () => {
        expect(fit.remoteSize(390, 700)).toEqual({ width: fit.MIN_WIDTH, height: 700 });
        expect(fit.remoteSize(844, 300)).toEqual({ width: 844, height: fit.MIN_HEIGHT });
    });

    it("never goes past the protocol's maximum", () => {
        expect(fit.remoteSize(20000, 9000)).toEqual({ width: fit.MAX_SIDE, height: fit.MAX_SIDE });
    });

    it("falls back to the minimum for a size it cannot read", () => {
        expect(fit.remoteSize(Number.NaN, Number.POSITIVE_INFINITY)).toEqual({ width: fit.MIN_WIDTH, height: fit.MIN_HEIGHT });
    });
});

describe("resize target", () => {
    it("asks for the first size", () => {
        expect(fit.resizeTarget(1024, 768, null)).toEqual({ width: 1024, height: 768 });
    });

    it("does not ask again for the size the remote side already has", () => {
        expect(fit.resizeTarget(1025, 769, { width: 1024, height: 768 })).toBeNull();
        expect(fit.resizeTarget(300, 200, { width: fit.MIN_WIDTH, height: fit.MIN_HEIGHT })).toBeNull();
    });

    it("asks when the phone turns", () => {
        expect(fit.resizeTarget(844, 390, { width: 640, height: 844 })).toEqual({ width: 844, height: fit.MIN_HEIGHT });
    });
});

describe("settle", () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    it("applies only the last size once it stops changing", () => {
        const apply = vi.fn();
        const pending = fit.settle(apply);
        pending.push({ width: 700, height: 500 });
        vi.advanceTimersByTime(fit.RESIZE_SETTLE_MS - 1);
        pending.push({ width: 800, height: 600 });
        vi.advanceTimersByTime(fit.RESIZE_SETTLE_MS - 1);
        expect(apply).not.toHaveBeenCalled();
        vi.advanceTimersByTime(1);
        expect(apply).toHaveBeenCalledTimes(1);
        expect(apply).toHaveBeenCalledWith({ width: 800, height: 600 });
    });

    it("drops a pending size when cancelled", () => {
        const apply = vi.fn();
        const pending = fit.settle(apply, 50);
        pending.push({ width: 700, height: 500 });
        pending.cancel();
        vi.advanceTimersByTime(100);
        expect(apply).not.toHaveBeenCalled();
    });
});
