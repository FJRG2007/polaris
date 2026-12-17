/**
 * A platform missing from the newest release is offered from the newest earlier
 * one that has it.
 *
 * A GitHub release is public from the moment it is published, and the terminal's
 * installers used to be attached one runner at a time after that: the Downloads
 * page read "Windows - Installer - Not in this release" on
 * `terminal-v0.2026.11.29.23.49.oss_00` while the Windows build was still running,
 * with a working installer one version back (docs/bugs/terminal-and-remote-desktops/BUG-0135).
 */

import { describe, expect, it } from "vitest";
import {
    TERMINAL_TAG_PREFIX,
    pickFileAcross,
    pickRelease,
    type ReleaseListing
} from "../../src/downloads/account/app-releases";

const terminal = (version: string, published: string, names: readonly string[]): ReleaseListing => {
    const tag = `terminal-v${version}`;
    return {
        tag_name: tag,
        html_url: `https://github.com/example/polaris/releases/tag/${tag}`,
        draft: false,
        prerelease: false,
        published_at: published,
        assets: names.map((name) => ({
            name,
            browser_download_url: `https://github.com/example/polaris/releases/download/${tag}/${name}`
        }))
    };
};

const ALL = ["PolarisTerminalSetup.exe", "PolarisTerminal.dmg", "PolarisTerminal-x86_64.AppImage"];

describe("a file the newest release lacks", () => {
    const releases = [
        terminal("0.2026.11.29.23.49.oss_00", "2026-11-30T00:20:09Z", [
            "PolarisTerminal.dmg",
            "PolarisTerminal-x86_64.AppImage"
        ]),
        terminal("0.2026.11.29.11.14.oss_00", "2026-11-29T11:50:00Z", ALL),
        terminal("0.2026.11.28.09.00.oss_00", "2026-11-28T09:30:00Z", ALL)
    ];

    it("comes from the newest earlier release that has it, naming that version", () => {
        const download = pickRelease(releases, TERMINAL_TAG_PREFIX)!;
        expect(download.version).toBe("0.2026.11.29.23.49.oss_00");
        const found = pickFileAcross(download, [".exe"]);
        expect(found?.earlier).toBe(true);
        expect(found?.version).toBe("0.2026.11.29.11.14.oss_00");
        expect(found?.file.url).toContain("terminal-v0.2026.11.29.11.14.oss_00/PolarisTerminalSetup.exe");
        expect(found?.url).toBe(
            "https://github.com/example/polaris/releases/tag/terminal-v0.2026.11.29.11.14.oss_00"
        );
    });

    it("still comes from the newest when the newest has it", () => {
        const download = pickRelease(releases, TERMINAL_TAG_PREFIX)!;
        const found = pickFileAcross(download, [".dmg"]);
        expect(found?.earlier).toBe(false);
        expect(found?.version).toBe("0.2026.11.29.23.49.oss_00");
    });

    it("is null when no recent release has it", () => {
        const download = pickRelease(releases, TERMINAL_TAG_PREFIX)!;
        expect(pickFileAcross(download, [".deb"])).toBeNull();
    });

    it("never comes from a draft or a prerelease", () => {
        const download = pickRelease(
            [
                releases[0]!,
                { ...releases[1]!, draft: true },
                { ...releases[2]!, prerelease: true }
            ],
            TERMINAL_TAG_PREFIX
        )!;
        expect(download.earlier).toBeUndefined();
        expect(pickFileAcross(download, [".exe"])).toBeNull();
    });

    it("carries no earlier list for a release that is the only one", () => {
        expect(pickRelease([releases[1]!], TERMINAL_TAG_PREFIX)).toEqual({
            url: "https://github.com/example/polaris/releases/tag/terminal-v0.2026.11.29.11.14.oss_00",
            version: "0.2026.11.29.11.14.oss_00",
            files: expect.any(Array)
        });
    });
});
