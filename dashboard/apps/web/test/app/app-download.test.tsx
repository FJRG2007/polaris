// @vitest-environment jsdom

/**
 * The two states of each app's download offer.
 *
 * Both used to be a link built out of the repository's name whether or not anything
 * was there, which is a button leading to a page reading "No releases found". So
 * what is asserted here is that a link is drawn only for a release that exists, and
 * that its absence still says the app is real - hiding the whole thing would leave
 * somebody who has heard of it looking for a button nobody drew.
 *
 * These halves take the answer rather than fetching it, so nothing here needs a
 * network; finding the release is covered in `updates/app-releases`.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import {
    DesktopDownloadOffer,
    DesktopFilesOffer,
    ExtensionDownloadOffer,
    ExtensionFilesOffer,
    TerminalFilesOffer
} from "@/components/app-download";
import { BrowserChoice } from "@polaris/ui/account-downloads/browser-choice";
import { withMessages } from "../setup/i18n";

describe("the desktop app's offer", () => {
    it("offers the download when a release exists, and names the version", () => {
        const html = renderToStaticMarkup(
            withMessages(
                <DesktopDownloadOffer
                    download={{
                        url: "https://github.com/example/polaris/releases/tag/desktop-v0.2.0",
                        version: "0.2.0",
                        files: []
                    }}
                />
            )
        );
        expect(html).toContain(
            'href="https://github.com/example/polaris/releases/tag/desktop-v0.2.0"'
        );
        expect(html).toContain("Download the desktop app");
        expect(html).toContain("0.2.0");
    });

    it("says the app exists but gives nothing to press when it has no release", () => {
        const html = renderToStaticMarkup(withMessages(<DesktopDownloadOffer download={null} />));
        expect(html).toContain("Download the desktop app");
        expect(html).toContain("Not released yet");
        expect(html).toContain("disabled");
        expect(html).not.toContain("href=");
    });
});

/**
 * The download center's rows, which name a platform rather than a filename.
 *
 * The files on a release are named by their packagers - forge writes
 * `Polaris-0.2.0-arm64.dmg`, WXT writes `polaris-0.1.0-firefox.zip` - and none of
 * that is what somebody looking for a Mac download reads for. So each row says
 * what it is and picks its own file, and the two ways that goes wrong are a row
 * linking the wrong file and a row linking nothing while looking like a button.
 */
describe("the desktop app's files", () => {
    const files = [
        { name: "Polaris-Setup.exe", url: "https://example.test/Polaris-Setup.exe" },
        { name: "Polaris-0.2.0-arm64.dmg", url: "https://example.test/arm64.dmg" },
        { name: "Polaris-0.2.0-x64.dmg", url: "https://example.test/x64.dmg" },
        { name: "polaris-desktop_0.2.0_amd64.deb", url: "https://example.test/polaris.deb" },
        { name: "Polaris-0.2.0-x64.AppImage", url: "https://example.test/polaris.AppImage" }
    ];

    const AGENTS = {
        windows: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
        macos: "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)",
        linux: "Mozilla/5.0 (X11; Linux x86_64)"
    } as const;

    afterEach(() => {
        cleanup();
        vi.restoreAllMocks();
    });

    /** The offer as a reader on `system` sees it: one system at a time, the
     *  reader's own first. */
    function filesOn(system: keyof typeof AGENTS, released: typeof files) {
        vi.spyOn(navigator, "userAgent", "get").mockReturnValue(AGENTS[system]);
        const { container } = render(
            withMessages(
                <DesktopFilesOffer
                    download={{
                        url: "https://github.com/example/polaris/releases/tag/desktop-v0.2.0",
                        version: "0.2.0",
                        files: released
                    }}
                />
            )
        );
        return container.innerHTML;
    }

    it("gives every platform its own file", () => {
        const windows = filesOn("windows", files);
        expect(windows).toContain("0.2.0");
        expect(windows).toContain('href="https://example.test/Polaris-Setup.exe"');
        expect(windows).not.toContain("Not in this release");
        cleanup();
        const mac = filesOn("macos", files);
        expect(mac).toContain('href="https://example.test/arm64.dmg"');
        expect(mac).toContain('href="https://example.test/x64.dmg"');
        expect(mac).not.toContain("Polaris-Setup.exe");
        cleanup();
        const linux = filesOn("linux", files);
        expect(linux).toContain('href="https://example.test/polaris.deb"');
        expect(linux).toContain('href="https://example.test/polaris.AppImage"');
        expect(linux).not.toContain("Not in this release");
    });

    it("keeps the two Mac images apart", () => {
        // One `.dmg` match for both architectures would hand an Intel Mac the
        // Apple-silicon image, which opens and then refuses to run.
        const html = filesOn("macos", [files[1]!, files[2]!]);
        const silicon = html.indexOf("Apple silicon");
        const intel = html.indexOf("macOS, Intel");
        expect(silicon).toBeGreaterThan(-1);
        expect(intel).toBeGreaterThan(silicon);
        expect(html.slice(silicon, intel)).toContain("arm64.dmg");
        expect(html.slice(intel)).toContain("x64.dmg");
    });

    it("says which platform is missing from a release that has the others", () => {
        expect(filesOn("windows", [files[0]!])).toContain(
            'href="https://example.test/Polaris-Setup.exe"'
        );
        cleanup();
        expect(filesOn("macos", [files[0]!])).toContain("Not in this release");
    });

    it("offers nothing to press when nothing has been released", () => {
        const html = renderToStaticMarkup(withMessages(<DesktopFilesOffer download={null} />));
        expect(html).toContain("Not available yet");
        expect(html).toContain("in its own window");
        expect(html).not.toContain("href=");
    });
});

/**
 * Polaris Terminal's installers, named as `terminal-release.yml` attaches them:
 * one per system, the Mac image universal, so a single row serves both kinds.
 */
describe("Polaris Terminal's files", () => {
    const tag = "terminal-v0.2026.11.29.11.14.oss_00";
    const base = `https://github.com/example/polaris/releases/download/${tag}`;
    const files = [
        { name: "PolarisTerminalSetup.exe", url: `${base}/PolarisTerminalSetup.exe` },
        { name: "PolarisTerminal.dmg", url: `${base}/PolarisTerminal.dmg` },
        { name: "PolarisTerminal-x86_64.AppImage", url: `${base}/PolarisTerminal-x86_64.AppImage` }
    ];
    const AGENTS = {
        windows: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
        macos: "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)",
        linux: "Mozilla/5.0 (X11; Linux x86_64)"
    } as const;

    afterEach(() => {
        cleanup();
        vi.restoreAllMocks();
    });

    function filesOn(system: keyof typeof AGENTS, released: typeof files) {
        vi.spyOn(navigator, "userAgent", "get").mockReturnValue(AGENTS[system]);
        const { container } = render(
            withMessages(
                <TerminalFilesOffer
                    download={{
                        url: `https://github.com/example/polaris/releases/tag/${tag}`,
                        version: "0.2026.11.29.11.14.oss_00",
                        files: released
                    }}
                />
            )
        );
        return container.innerHTML;
    }

    it("hands each system its own installer, with the version", () => {
        const windows = filesOn("windows", files);
        expect(windows).toContain("0.2026.11.29.11.14.oss_00");
        expect(windows).toContain(`href="${base}/PolarisTerminalSetup.exe"`);
        expect(windows).not.toContain("Not in this release");
        cleanup();
        const mac = filesOn("macos", files);
        expect(mac).toContain(`href="${base}/PolarisTerminal.dmg"`);
        expect(mac).not.toContain("Apple silicon");
        cleanup();
        const linux = filesOn("linux", files);
        expect(linux).toContain(`href="${base}/PolarisTerminal-x86_64.AppImage"`);
        expect(linux).not.toContain("Not in this release");
    });

    it("says which system a release is missing, instead of a button", () => {
        // A build that failed on one runner still publishes the others.
        const mac = filesOn("macos", [files[0]!, files[2]!]);
        expect(mac).toContain("Not in this release");
        expect(mac).not.toContain(".dmg");
    });

    it("offers a system the newest release lacks from the earlier one that has it", () => {
        // terminal-v0.2026.11.29.23.49.oss_00 was public while its Windows build
        // was still running (BUG-0135): Windows gets the version before, named.
        const earlierTag = "terminal-v0.2026.11.28.09.00.oss_00";
        const earlierBase = `https://github.com/example/polaris/releases/download/${earlierTag}`;
        vi.spyOn(navigator, "userAgent", "get").mockReturnValue(AGENTS.windows);
        const { container } = render(
            withMessages(
                <TerminalFilesOffer
                    download={{
                        url: `https://github.com/example/polaris/releases/tag/${tag}`,
                        version: "0.2026.11.29.11.14.oss_00",
                        files: [files[1]!, files[2]!],
                        earlier: [
                            {
                                url: `https://github.com/example/polaris/releases/tag/${earlierTag}`,
                                version: "0.2026.11.28.09.00.oss_00",
                                files: [
                                    {
                                        name: "PolarisTerminalSetup.exe",
                                        url: `${earlierBase}/PolarisTerminalSetup.exe`
                                    }
                                ]
                            }
                        ]
                    }}
                />
            )
        );
        const html = container.innerHTML;
        expect(html).toContain(`href="${earlierBase}/PolarisTerminalSetup.exe"`);
        expect(html).toContain("From version 0.2026.11.28.09.00.oss_00");
        expect(html).not.toContain("Not in this release");
    });

    it("offers nothing to press when nothing has been released", () => {
        const html = renderToStaticMarkup(withMessages(<TerminalFilesOffer download={null} />));
        expect(html).toContain("Not available yet");
        expect(html).not.toContain("href=");
    });

    it("says GitHub could not be asked, rather than that there is nothing", () => {
        const html = renderToStaticMarkup(
            withMessages(<TerminalFilesOffer download={null} unreachable="example/polaris" />)
        );
        expect(html).toContain("GitHub did not answer");
        expect(html).toContain('href="https://github.com/example/polaris/releases"');
    });
});

describe("the extension's files", () => {
    it("shows only the package of the browser picked on the card", () => {
        const download = {
            version: "0.1.89",
            url: "https://example.test/release",
            files: [
                { name: "polaris-0.1.89-chrome.zip", url: "https://example.test/chrome.zip" },
                { name: "polaris-0.1.89-firefox.zip", url: "https://example.test/firefox.zip" }
            ]
        };
        const offer = (browser: "brave" | "firefox") =>
            renderToStaticMarkup(
                withMessages(
                    <BrowserChoice.Provider value={browser}>
                        <ExtensionFilesOffer download={download as never} />
                    </BrowserChoice.Provider>
                )
            );
        expect(offer("brave")).toContain("Brave");
        expect(offer("brave")).not.toContain("Firefox");
        expect(offer("firefox")).toContain("Firefox");
        expect(offer("firefox")).not.toContain("Brave");
    });

    it("offers the package for each browser, never the sources archive", () => {
        // The sources archive is a zip on the same release, and handing it to
        // somebody as the add-on is a download that installs nothing.
        const html = renderToStaticMarkup(
            withMessages(
                <ExtensionFilesOffer
                    download={{
                        url: "https://github.com/example/polaris/releases/tag/extension-v0.1.0",
                        version: "0.1.0",
                        files: [
                            {
                                name: "polaris-0.1.0-sources.zip",
                                url: "https://example.test/sources.zip"
                            },
                            {
                                name: "polaris-0.1.0-chrome.zip",
                                url: "https://example.test/chrome.zip"
                            },
                            {
                                name: "polaris-0.1.0-firefox.zip",
                                url: "https://example.test/firefox.zip"
                            }
                        ]
                    }}
                />
            )
        );
        expect(html).toContain('href="https://example.test/chrome.zip"');
        expect(html).toContain('href="https://example.test/firefox.zip"');
        expect(html).not.toContain("sources.zip");
    });

    it("says none has been published rather than drawing empty rows", () => {
        const html = renderToStaticMarkup(withMessages(<ExtensionFilesOffer download={null} />));
        expect(html).toContain("No version has been published yet");
        expect(html).toContain("one per browser");
        expect(html).not.toContain("href=");
    });
});

describe("the extension's offer", () => {
    it("offers the package when one has been published, and names the version", () => {
        const html = renderToStaticMarkup(
            withMessages(
                <ExtensionDownloadOffer
                    download={{
                        url: "https://github.com/example/polaris/releases/tag/extension-v0.1.0",
                        version: "0.1.0",
                        files: []
                    }}
                />
            )
        );
        expect(html).toContain(
            'href="https://github.com/example/polaris/releases/tag/extension-v0.1.0"'
        );
        expect(html).toContain("0.1.0");
        expect(html).not.toContain("nothing to load");
    });

    it("says why there is nothing to press when none has been", () => {
        const html = renderToStaticMarkup(withMessages(<ExtensionDownloadOffer download={null} />));
        expect(html).toContain("Download the extension");
        expect(html).toContain("nothing to load");
        expect(html).toContain("disabled");
        expect(html).not.toContain("href=");
    });
});

describe("when GitHub could not be asked", () => {
    it("says so and links the release page, instead of claiming nothing is released", () => {
        for (const html of [
            renderToStaticMarkup(
                withMessages(<DesktopFilesOffer download={null} unreachable="example/polaris" />)
            ),
            renderToStaticMarkup(
                withMessages(<ExtensionFilesOffer download={null} unreachable="example/polaris" />)
            )
        ]) {
            expect(html).toContain("GitHub did not answer just now");
            expect(html).toContain('href="https://github.com/example/polaris/releases"');
            expect(html).not.toContain("Not available yet");
            expect(html).not.toContain("No version has been published yet");
        }
    });
});
