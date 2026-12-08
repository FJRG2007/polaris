/**
 * What a start does about an update before any window opens: a newer version
 * installs and the app restarts into it; no answer in time, no newer version,
 * or a failure opens the version already installed.
 */

import { describe, expect, it, vi } from "vitest";
import { decideAtLaunch, type LaunchPhase } from "../../src/main/launch-update";

const never = <T>() => new Promise<T>(() => undefined);

function phases() {
    const seen: LaunchPhase[] = [];
    return { seen, onPhase: (phase: LaunchPhase) => seen.push(phase) };
}

describe("deciding at launch", () => {
    it("opens the current version when the check does not answer in time", async () => {
        vi.useFakeTimers();
        try {
            const { seen, onPhase } = phases();
            const decision = decideAtLaunch({ installing: never(), installed: never(), checkMs: 9_000, onPhase });
            await vi.advanceTimersByTimeAsync(9_000);
            await expect(decision).resolves.toBe("open-current");
            expect(seen).toEqual([{ kind: "checking" }]);
        } finally {
            vi.useRealTimers();
        }
    });

    it("opens the current version when there is nothing newer", async () => {
        const decision = await decideAtLaunch({ installing: Promise.resolve(null), installed: never() });
        expect(decision).toBe("open-current");
    });

    it("opens the current version when the check fails", async () => {
        const decision = await decideAtLaunch({ installing: Promise.reject(new Error("offline")), installed: never() });
        expect(decision).toBe("open-current");
    });

    it("installs a newer version and restarts into it, saying so on the way", async () => {
        const { seen, onPhase } = phases();
        const decision = await decideAtLaunch({ installing: Promise.resolve("0.1.4"), installed: Promise.resolve(true), onPhase });
        expect(decision).toBe("restart");
        expect(seen).toEqual([{ kind: "checking" }, { kind: "updating", version: "0.1.4" }, { kind: "starting" }]);
    });

    it("opens the current version when the install fails", async () => {
        const failed = await decideAtLaunch({ installing: Promise.resolve("0.1.4"), installed: Promise.resolve(false) });
        const threw = await decideAtLaunch({ installing: Promise.resolve("0.1.4"), installed: Promise.reject(new Error("checksum")) });
        expect([failed, threw]).toEqual(["open-current", "open-current"]);
    });

    it("opens the current version when the install runs past its cap", async () => {
        vi.useFakeTimers();
        try {
            const decision = decideAtLaunch({ installing: Promise.resolve("0.1.4"), installed: never(), installMs: 120_000 });
            await vi.advanceTimersByTimeAsync(120_000);
            await expect(decision).resolves.toBe("open-current");
        } finally {
            vi.useRealTimers();
        }
    });
});
