import { describe, expect, it } from "vitest";
import { browserLaunch } from "../../src/main/quicklink-browser";

const URL_ = "https://example.test/?q=a%20b";

describe("quicklink browsers", () => {
    it("starts an installed browser on Windows with the link as one argument", () => {
        const env = { ProgramFiles: "C:\\Program Files", LOCALAPPDATA: "C:\\Users\\u\\AppData\\Local" };
        const installed = new Set(["C:\\Users\\u\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe"]);
        expect(browserLaunch("chrome", URL_, "win32", env, (path) => installed.has(path))).toEqual({
            file: "C:\\Users\\u\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe",
            args: [URL_]
        });
        expect(browserLaunch("firefox", URL_, "win32", env, () => false)).toBeNull();
        expect(browserLaunch("safari", URL_, "win32", env, () => true)).toBeNull();
    });

    it("opens a macOS browser by its application name", () => {
        expect(browserLaunch("brave", URL_, "darwin", { HOME: "/Users/u" }, (path) => path === "/Applications/Brave Browser.app")).toEqual({
            file: "/usr/bin/open",
            args: ["-a", "Brave Browser", URL_]
        });
    });

    it("finds a Linux browser on the usual paths", () => {
        expect(browserLaunch("edge", URL_, "linux", {}, (path) => path === "/usr/bin/microsoft-edge-stable")).toEqual({
            file: "/usr/bin/microsoft-edge-stable",
            args: [URL_]
        });
    });

    it("never starts anything for the default or for a name it does not know", () => {
        expect(browserLaunch("default", URL_, "win32", { ProgramFiles: "C:\\P" }, () => true)).toBeNull();
        expect(browserLaunch("C:\\Windows\\System32\\cmd.exe", URL_, "win32", { ProgramFiles: "C:\\P" }, () => true)).toBeNull();
        expect(browserLaunch("../chrome", URL_, "linux", {}, () => true)).toBeNull();
    });
});
