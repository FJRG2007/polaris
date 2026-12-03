/**
 * A page hands the app a link, and the app takes only a file of one of
 * Polaris's own releases that this system can start; what it is checked against
 * comes from GitHub, never from the page.
 */

import { describe, expect, it } from "vitest";
import {
    expectedFile,
    innoOutcome,
    releaseApiUrl,
    releaseAsset,
    releaseInstallRequestSchema,
    trustedDownloadHost
} from "@/shared/release-install";

const REPO = "FJRG2007/polaris";
const BASE = `https://github.com/${REPO}/releases/download`;
const TAG = "terminal-v0.2026.12.01.10.30.oss_01";

describe("which links the app takes", () => {
    it("takes the terminal's installer for this system only", () => {
        expect(releaseAsset(`${BASE}/${TAG}/PolarisTerminalSetup.exe`, REPO, "win32", "x64")).toEqual({
            tag: TAG,
            name: "PolarisTerminalSetup.exe",
            kind: "inno-installer"
        });
        expect(releaseAsset(`${BASE}/${TAG}/PolarisTerminal.dmg`, REPO, "darwin", "arm64")?.kind).toBe("disk-image");
        expect(releaseAsset(`${BASE}/${TAG}/PolarisTerminal-x86_64.AppImage`, REPO, "linux", "x64")?.kind).toBe("appimage");
        // Another system's file, or another processor's, is the browser's download.
        expect(releaseAsset(`${BASE}/${TAG}/PolarisTerminal.dmg`, REPO, "win32", "x64")).toBeNull();
        expect(releaseAsset(`${BASE}/${TAG}/PolarisTerminalSetup.exe`, REPO, "linux", "x64")).toBeNull();
        expect(releaseAsset(`${BASE}/${TAG}/PolarisTerminal-x86_64.AppImage`, REPO, "linux", "arm64")).toBeNull();
    });

    it("takes the Stream Deck plugin where the Stream Deck app runs", () => {
        const url = `${BASE}/streamdeck-v1.4.0/com.polaris.deck.streamDeckPlugin`;
        expect(releaseAsset(url, REPO, "win32", "x64")?.kind).toBe("streamdeck-plugin");
        expect(releaseAsset(url, REPO, "darwin", "arm64")?.kind).toBe("streamdeck-plugin");
        expect(releaseAsset(url, REPO, "linux", "x64")).toBeNull();
    });

    it("refuses products that cannot be started from here", () => {
        expect(releaseAsset(`${BASE}/desktop-v0.1.170/Polaris-Setup.exe`, REPO, "win32", "x64")).toBeNull();
        expect(releaseAsset(`${BASE}/extension-v1.0.0/polaris-chrome.zip`, REPO, "win32", "x64")).toBeNull();
        expect(releaseAsset(`${BASE}/companion-v1.0.0/polaris.tgz`, REPO, "win32", "x64")).toBeNull();
        expect(releaseAsset(`${BASE}/terminal-v/PolarisTerminalSetup.exe`, REPO, "win32", "x64")).toBeNull();
    });

    it("refuses any address that is not this repository's release download", () => {
        const refused = [
            "http://github.com/FJRG2007/polaris/releases/download/terminal-v1/PolarisTerminalSetup.exe",
            "https://evil.example/FJRG2007/polaris/releases/download/terminal-v1/PolarisTerminalSetup.exe",
            "https://github.com.evil.example/FJRG2007/polaris/releases/download/terminal-v1/PolarisTerminalSetup.exe",
            "https://github.com:444/FJRG2007/polaris/releases/download/terminal-v1/PolarisTerminalSetup.exe",
            "https://user@github.com/FJRG2007/polaris/releases/download/terminal-v1/PolarisTerminalSetup.exe",
            "https://github.com/someone/polaris/releases/download/terminal-v1/PolarisTerminalSetup.exe",
            "https://github.com/FJRG2007/polaris/releases/download/terminal-v1/PolarisTerminalSetup.exe?x=1",
            "https://github.com/FJRG2007/polaris/releases/download/terminal-v1/PolarisTerminalSetup.exe#x",
            "https://github.com/FJRG2007/polaris/releases/download/terminal-v1/../PolarisTerminalSetup.exe",
            "https://github.com/FJRG2007/polaris/releases/download/terminal-v1/%2e%2e/x.exe",
            "https://github.com/FJRG2007/polaris/releases/download/terminal-v1/sub/PolarisTerminalSetup.exe",
            "https://github.com/FJRG2007/polaris/releases/download/terminal-v1..x/PolarisTerminalSetup.exe",
            "file:///C:/Windows/System32/calc.exe",
            "not a url"
        ];
        for (const url of refused) expect(releaseAsset(url, REPO, "win32", "x64"), url).toBeNull();
    });

    it("takes an object with a bounded link and nothing else", () => {
        expect(releaseInstallRequestSchema.safeParse({ url: `${BASE}/${TAG}/a.exe` }).success).toBe(true);
        expect(releaseInstallRequestSchema.safeParse({ url: "x".repeat(2049) }).success).toBe(false);
        expect(releaseInstallRequestSchema.safeParse("https://github.com").success).toBe(false);
    });
});

describe("what a file is checked against", () => {
    const url = `${BASE}/${TAG}/PolarisTerminalSetup.exe`;
    const digest = "a".repeat(64);
    const asset = { name: "PolarisTerminalSetup.exe", size: 1234, browser_download_url: url, digest: `sha256:${digest.toUpperCase()}` };

    it("reads the size and SHA-256 GitHub lists for the file", () => {
        expect(expectedFile({ assets: [asset] }, url)).toEqual({ size: 1234, sha256: digest });
        expect(expectedFile({ assets: [{ ...asset, digest: null }] }, url)).toEqual({ size: 1234, sha256: null });
    });

    it("answers nothing for a draft, a missing file, an empty one or a malformed answer", () => {
        expect(expectedFile({ draft: true, assets: [asset] }, url)).toBeNull();
        expect(expectedFile({ assets: [{ ...asset, browser_download_url: `${url}x` }] }, url)).toBeNull();
        expect(expectedFile({ assets: [{ ...asset, size: 0 }] }, url)).toBeNull();
        expect(expectedFile({ message: "Not Found" }, url)).toBeNull();
    });

    it("asks the API of this repository for the tag", () => {
        expect(releaseApiUrl(REPO, TAG)).toBe(`https://api.github.com/repos/${REPO}/releases/tags/${TAG}`);
    });

    it("follows a redirect only to GitHub's file hosts", () => {
        expect(trustedDownloadHost("https://release-assets.githubusercontent.com/x")).toBe(true);
        expect(trustedDownloadHost("https://objects.githubusercontent.com/x")).toBe(true);
        expect(trustedDownloadHost("https://evil.example/x")).toBe(false);
        expect(trustedDownloadHost("http://objects.githubusercontent.com/x")).toBe(false);
    });

    it("tells an installer's cancel from its failure", () => {
        expect(innoOutcome(0)).toBe("installed");
        expect(innoOutcome(2)).toBe("cancelled");
        expect(innoOutcome(5)).toBe("cancelled");
        expect(innoOutcome(1)).toBe("install");
        expect(innoOutcome(null)).toBe("install");
    });
});
