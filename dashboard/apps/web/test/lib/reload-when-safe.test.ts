/**
 * No automatic reload from under a call.
 *
 * Reported 2026-12-17: an update took everybody out of an ongoing call. A tab
 * in a call holds its reload (`holdReload`), and every automatic reload has to
 * ask: the error boundary's recovery after a restart did not, and reloaded the
 * moment the server answered. Pinned here: while anything holds, nothing
 * reloads, however long it takes; the reload happens by itself once released;
 * and a spent budget reloads nothing.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let safe = true;
const reloadNow = vi.fn();
vi.mock("@/lib/reload-safety", () => ({
    safeToReload: () => safe,
    reloadNow: () => reloadNow()
}));

const { reloadWhenSafe, RELOAD_RECHECK_MS } = await import("@/lib/reload-when-safe");

beforeEach(() => {
    safe = true;
    reloadNow.mockClear();
    vi.useFakeTimers();
});

afterEach(() => {
    vi.useRealTimers();
});

describe("a reload that waits for a safe moment", () => {
    it("reloads at once on a quiet page", () => {
        const onReloading = vi.fn();
        reloadWhenSafe({ claim: () => true, onReloading });

        expect(reloadNow).toHaveBeenCalledTimes(1);
        expect(onReloading).toHaveBeenCalledTimes(1);
    });

    it("never reloads a tab that is in a call, however long the call lasts", () => {
        safe = false;
        const onHeld = vi.fn();
        const stop = reloadWhenSafe({ claim: () => true, onHeld });

        vi.advanceTimersByTime(30 * 60_000);

        expect(reloadNow).not.toHaveBeenCalled();
        expect(onHeld).toHaveBeenCalledTimes(1);
        stop();
    });

    it("reloads by itself once the call is over", () => {
        safe = false;
        reloadWhenSafe({ claim: () => true });
        vi.advanceTimersByTime(RELOAD_RECHECK_MS * 5);
        expect(reloadNow).not.toHaveBeenCalled();

        safe = true;
        vi.advanceTimersByTime(RELOAD_RECHECK_MS);

        expect(reloadNow).toHaveBeenCalledTimes(1);
        // And only once: the wait is over.
        vi.advanceTimersByTime(RELOAD_RECHECK_MS * 5);
        expect(reloadNow).toHaveBeenCalledTimes(1);
    });

    it("stops waiting when the page lets go of it", () => {
        safe = false;
        const stop = reloadWhenSafe({ claim: () => true });
        stop();
        safe = true;
        vi.advanceTimersByTime(RELOAD_RECHECK_MS * 3);

        expect(reloadNow).not.toHaveBeenCalled();
    });

    it("reloads nothing once the budget is spent", () => {
        const onRefused = vi.fn();
        reloadWhenSafe({ claim: () => false, onRefused });

        expect(reloadNow).not.toHaveBeenCalled();
        expect(onRefused).toHaveBeenCalledTimes(1);
    });
});
