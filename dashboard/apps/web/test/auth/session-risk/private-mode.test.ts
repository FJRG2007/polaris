/**
 * The private-window detector: the engine from its own error message, then the
 * engine's storage tell - all feature-detected, and an unknown is an unknown.
 */

import { describe, expect, it } from "vitest";
import {
    chromiumQuotaLimit,
    engineFromMessageLength,
    privateModeFor,
    reportablePrivateMode
} from "../../../src/lib/session-risk/private-mode";

describe("engine", () => {
    it("reads the engine from the RangeError message length", () => {
        expect(engineFromMessageLength(51)).toBe("chromium");
        expect(engineFromMessageLength(25)).toBe("gecko");
        expect(engineFromMessageLength(44)).toBe("webkit");
        expect(engineFromMessageLength(43)).toBe("webkit");
        expect(engineFromMessageLength(0)).toBe("unknown");
    });
});

describe("private window", () => {
    const heap = 4 * 1024 ** 3;

    it("reads a capped Chromium quota as private", async () => {
        expect(
            await privateModeFor(
                "chromium",
                { estimate: async () => ({ quota: 200 * 1024 ** 2 }) },
                heap
            )
        ).toBe(true);
        expect(
            await privateModeFor(
                "chromium",
                { estimate: async () => ({ quota: 300 * 1024 ** 3 }) },
                heap
            )
        ).toBe(false);
        expect(chromiumQuotaLimit(undefined)).toBe(2 * 1024 ** 3);
    });

    it("reads a refused origin-private file system as private in Firefox and Safari", async () => {
        const refused = (message: string) => ({
            getDirectory: async () => {
                throw new Error(message);
            }
        });
        expect(
            await privateModeFor("gecko", refused("Security error when calling GetDirectory"), heap)
        ).toBe(true);
        expect(
            await privateModeFor("webkit", refused("UnknownError: unknown transient reason"), heap)
        ).toBe(true);
        expect(await privateModeFor("gecko", { getDirectory: async () => ({}) }, heap)).toBe(false);
    });

    it("answers nothing when it cannot tell", async () => {
        expect(await privateModeFor("chromium", {}, heap)).toBeNull();
        expect(await privateModeFor("gecko", {}, heap)).toBeNull();
        expect(
            await privateModeFor("unknown", { estimate: async () => ({ quota: 1 }) }, heap)
        ).toBeNull();
        expect(await privateModeFor("chromium", undefined, heap)).toBeNull();
    });
});

describe("what the proof call reports", () => {
    it("keeps Chromium's quota guess of a private window to the page", () => {
        expect(reportablePrivateMode("chromium", true)).toBeNull();
        expect(reportablePrivateMode("chromium", false)).toBe(false);
        expect(reportablePrivateMode("gecko", true)).toBe(true);
        expect(reportablePrivateMode("webkit", true)).toBe(true);
        expect(reportablePrivateMode("unknown", null)).toBeNull();
    });
});
