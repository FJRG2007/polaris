/**
 * Telling an old build from a blip, and keeping the reload that cures it from
 * looping.
 *
 * A refused server action id only happens across a deploy, so it is trusted on
 * its own. A chunk that failed to load is also a dropped connection, so it counts
 * as an update only when the server answers with a different build. And the
 * reloads a tab spends on one target are bounded, so a build that keeps failing
 * is a card, not a page that reloads forever.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { claimStaleReload, decideStaleRecovery, staleBuildKind } from "@/lib/stale-build";

function sessionStorageStub() {
    const held = new Map<string, string>();
    return {
        getItem: (key: string) => held.get(key) ?? null,
        setItem: (key: string, value: string) => void held.set(key, value)
    };
}

describe("staleBuildKind", () => {
    it("names a refused server action", () => {
        expect(staleBuildKind(new Error('Server Action "60b910" was not found on the server'))).toBe("action");
        expect(staleBuildKind(new Error("Failed to find Server Action \"abc\""))).toBe("action");
    });

    it("names a chunk that failed to load", () => {
        expect(staleBuildKind(new Error("Loading chunk 812 failed."))).toBe("chunk");
        expect(staleBuildKind({ name: "ChunkLoadError", message: "" })).toBe("chunk");
        expect(staleBuildKind(new Error("Failed to fetch dynamically imported module: /x.js"))).toBe("chunk");
    });

    it("leaves every other failure alone", () => {
        expect(staleBuildKind(new Error("Cannot read properties of undefined"))).toBeNull();
        expect(staleBuildKind(null)).toBeNull();
        expect(staleBuildKind(undefined)).toBeNull();
    });
});

describe("decideStaleRecovery", () => {
    it("trusts a refused action whatever the server says", () => {
        expect(decideStaleRecovery("action", null, null)).toBe("updated");
        expect(decideStaleRecovery("action", "a", "a")).toBe("updated");
    });

    it("counts a chunk as an update only when the build differs", () => {
        expect(decideStaleRecovery("chunk", "a", "b")).toBe("updated");
        expect(decideStaleRecovery("chunk", "a", "a")).toBe("transient");
        expect(decideStaleRecovery("chunk", null, "b")).toBe("transient");
        expect(decideStaleRecovery("chunk", "a", null)).toBe("transient");
        expect(decideStaleRecovery("chunk", "a", undefined)).toBe("transient");
    });
});

describe("claimStaleReload", () => {
    beforeEach(() => {
        vi.stubGlobal("window", { sessionStorage: sessionStorageStub() });
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it("stops after the limit for one target", () => {
        expect(claimStaleReload("b", 2, 0)).toBe(true);
        expect(claimStaleReload("b", 2, 20_000)).toBe(true);
        expect(claimStaleReload("b", 2, 40_000)).toBe(false);
    });

    it("keeps a gap between two reloads", () => {
        expect(claimStaleReload("b", 3, 0)).toBe(true);
        expect(claimStaleReload("b", 3, 5_000)).toBe(false);
        expect(claimStaleReload("b", 3, 10_000)).toBe(true);
    });

    it("gives a new target its own budget", () => {
        expect(claimStaleReload("b", 1, 0)).toBe(true);
        expect(claimStaleReload("b", 1, 20_000)).toBe(false);
        expect(claimStaleReload("c", 1, 20_001)).toBe(true);
    });

    it("refuses when storage is denied", () => {
        vi.stubGlobal("window", {
            get sessionStorage(): Storage {
                throw new Error("denied");
            }
        });
        expect(claimStaleReload("b", 3, 0)).toBe(false);
    });
});
