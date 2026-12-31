/** The system's settings pages: fixed addresses per system, found by name or by another word for them. */

import { describe, expect, it } from "vitest";
import { matchScore } from "../../src/shared/launcher";
import { settingsPages } from "../../src/shared/system-settings";

describe("system settings pages", () => {
    it("lists each system's own addresses, and none on Linux", () => {
        const windows = settingsPages("win32");
        const mac = settingsPages("darwin");
        expect(windows.every((page) => /^ms-settings:[a-z-]+$/.test(page.uri))).toBe(true);
        expect(mac.every((page) => /^x-apple\.systempreferences:com\.apple\.[A-Za-z.-]+$/.test(page.uri))).toBe(true);
        for (const list of [windows, mac]) expect(new Set(list.map((page) => page.id)).size).toBe(list.length);
        expect(settingsPages("linux")).toEqual([]);
    });

    it("is found by its name and by the other words for it", () => {
        const found = (query: string) =>
            settingsPages("win32")
                .filter((page) => matchScore(query, { ...page, context: "System settings" }) >= 50)
                .map((page) => page.uri);
        expect(found("bluet")).toContain("ms-settings:bluetooth");
        expect(found("volume")).toContain("ms-settings:sound");
    });
});
