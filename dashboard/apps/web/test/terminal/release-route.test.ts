import { afterEach, describe, expect, it, vi } from "vitest";

const download = vi.hoisted(() => vi.fn());

vi.mock("@polaris/config", () => ({ loadEnv: () => ({ POLARIS_REPO: "owner/repo" }) }));
vi.mock("@/lib/public-limit", () => ({ publicLimit: async () => null }));
vi.mock("@/lib/app-releases", () => ({
    terminalDownload: download,
    pickFile: (files: { name: string; url: string }[], has: string[]) =>
        files.find((file) => has.every((term) => file.name.toLowerCase().includes(term))) ?? null
}));

import { GET } from "../../src/app/api/polaris/terminal-release/route";

const release = {
    url: "https://example.test/release",
    version: "v0.2026.01.01.00.00.oss_00",
    files: [{ name: "PolarisTerminalSetup.exe", url: "https://example.test/setup.exe" }]
};

const location = async (query: string) =>
    (await GET(new Request(`http://localhost/api/polaris/terminal-release${query}`))).headers.get(
        "location"
    );

afterEach(() => download.mockReset());

describe("terminal release download", () => {
    it("goes straight to the installer for the system", async () => {
        download.mockResolvedValue(release);
        expect(await location("?os=windows")).toBe("https://example.test/setup.exe");
    });

    it("opens the release without a system, or with no file for it", async () => {
        download.mockResolvedValue(release);
        expect(await location("")).toBe(release.url);
        expect(await location("?os=linux")).toBe(release.url);
        expect(await location("?os=../evil")).toBe(release.url);
    });

    it("opens the list when no release could be read", async () => {
        download.mockResolvedValue(null);
        expect(await location("?os=windows")).toContain("github.com/owner/repo/releases");
    });
});
