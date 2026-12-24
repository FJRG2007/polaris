/**
 * A Windows desktop app several releases behind is told to update; one that is
 * merely a release late, a current one, a Mac and a browser are left alone.
 */

import { describe, expect, it } from "vitest";
import { STALE_AFTER_RELEASES, staleDesktop } from "@/lib/desktop-stale";

const windows = (version: string) =>
    `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Polaris/${version} Chrome/152.0.0.0 Electron/44.3.0 Safari/537.36`;
const mac = (version: string) =>
    `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Polaris/${version} Chrome/152.0.0.0 Electron/44.3.0 Safari/537.36`;
const brave =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36";

describe("a desktop app stuck behind the newest release", () => {
    it("names both versions for 0.1.152 against 0.1.205", () => {
        expect(staleDesktop(windows("0.1.152"), "0.1.205")).toEqual({ current: "0.1.152", latest: "0.1.205" });
    });

    it("leaves an app that is only a release or two late to its own updater", () => {
        expect(staleDesktop(windows("0.1.204"), "0.1.205")).toBeNull();
        expect(staleDesktop(windows(`0.1.${205 - STALE_AFTER_RELEASES + 1}`), "0.1.205")).toBeNull();
        expect(staleDesktop(windows(`0.1.${205 - STALE_AFTER_RELEASES}`), "0.1.205")).not.toBeNull();
    });

    it("treats an older minor or major as stuck whatever the patch", () => {
        expect(staleDesktop(windows("0.0.999"), "0.1.1")).not.toBeNull();
    });

    it("says nothing for a current or newer app", () => {
        expect(staleDesktop(windows("0.1.205"), "0.1.205")).toBeNull();
        expect(staleDesktop(windows("0.1.300"), "0.1.205")).toBeNull();
    });

    it("says nothing for a Mac, a browser, or an unknown newest version", () => {
        expect(staleDesktop(mac("0.1.152"), "0.1.205")).toBeNull();
        expect(staleDesktop(brave, "0.1.205")).toBeNull();
        expect(staleDesktop(windows("0.1.152"), null)).toBeNull();
        expect(staleDesktop(null, "0.1.205")).toBeNull();
    });
});
