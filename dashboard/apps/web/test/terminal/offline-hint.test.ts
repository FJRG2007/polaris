import { describe, expect, it } from "vitest";
import {
    offlineHintKeys,
    terminalDownloadHref
} from "../../src/app/(app)/account/terminals/offline-hint";

const terminal = {
    controlWithheld: false,
    reachable: true,
    lastSeenAt: null,
    outdated: false,
    manualUpdate: false,
    os: "windows"
};

describe("offlineHintKeys", () => {
    it("says an old version updates, and how to keep it there", () => {
        expect(offlineHintKeys({ ...terminal, outdated: true })).toEqual([
            "outdatedHint",
            "startAtLoginHint"
        ]);
    });

    it("says to download when the old version cannot update itself", () => {
        expect(
            offlineHintKeys({ ...terminal, outdated: true, manualUpdate: true, os: "linux" })
        ).toEqual(["manualUpdateHint"]);
    });

    it("tells one that was here before to open it and start it at login", () => {
        expect(
            offlineHintKeys({ ...terminal, os: "macos", lastSeenAt: "2026-01-01T00:00:00.000Z" })
        ).toEqual(["offlineHint", "startAtLoginHint"]);
    });

    it("does not offer starting at login where the terminal has no such switch", () => {
        expect(offlineHintKeys({ ...terminal, os: "linux" })).toEqual(["neverConnectedHint"]);
    });

    it("says only what stops a sign-in that could not connect anyway", () => {
        expect(offlineHintKeys({ ...terminal, controlWithheld: true })).toEqual([
            "controlWithheldHint"
        ]);
        expect(offlineHintKeys({ ...terminal, reachable: false })).toEqual(["unreachableHint"]);
    });
});

describe("terminalDownloadHref", () => {
    it("asks for the installer of the terminal's system", () => {
        expect(terminalDownloadHref("windows")).toBe("/api/polaris/terminal-release?os=windows");
        expect(terminalDownloadHref("macOS")).toBe("/api/polaris/terminal-release?os=macos");
        expect(terminalDownloadHref("darwin")).toBe("/api/polaris/terminal-release?os=macos");
        expect(terminalDownloadHref("linux")).toBe("/api/polaris/terminal-release?os=linux");
    });

    it("names no system it does not know", () => {
        expect(terminalDownloadHref("Unknown OS")).toBe("/api/polaris/terminal-release");
        expect(terminalDownloadHref(null)).toBe("/api/polaris/terminal-release");
    });
});
