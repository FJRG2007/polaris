// @vitest-environment jsdom

/**
 * A download on the Downloads page: in a browser, and in a desktop app older
 * than `installRelease`, the link and the browser's guide as before; inside a
 * desktop app that has it, for a file it can start, the app installs it and the
 * page shows the progress and the result instead.
 */

import type { ReactNode } from "react";
import { I18nContext } from "../../src/i18n";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DownloadWithGuide } from "../../src/downloads/account/download-guide";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import {
    desktopReleaseInstallable,
    type DesktopReleaseInstaller,
    type ReleaseInstallProgress,
    type ReleaseInstallResult
} from "../../src/downloads/account/desktop-release-install";
import en from "../../../../apps/web/messages/en-US/account.json" with { type: "json" };
import es from "../../../../apps/web/messages/es-ES/account.json" with { type: "json" };

const URL_EXE =
    "https://github.com/FJRG2007/polaris/releases/download/terminal-v0.2026.12.01.10.30.oss_01/PolarisTerminalSetup.exe";
const auto = en.downloads.guide.auto;

afterEach(() => {
    cleanup();
    delete (window as { polarisDesktop?: unknown }).polarisDesktop;
});

function inEnglish(children: ReactNode) {
    return (
        <I18nContext.Provider value={{ locale: "en-US", messages: { account: en as never } }}>
            {children}
        </I18nContext.Provider>
    );
}

function terminalButton(fileName = "PolarisTerminalSetup.exe", href = URL_EXE) {
    return inEnglish(
        <DownloadWithGuide item="terminal" href={href} fileName={fileName} size="sm">
            Download
        </DownloadWithGuide>
    );
}

/** A desktop bridge whose install answers with `results` in turn, and whose
 *  progress listener the test drives. */
function desktopWith(results: ReleaseInstallResult[], platform = "win32") {
    let listener: ((progress: ReleaseInstallProgress) => void) | null = null;
    let finish: (result: ReleaseInstallResult) => void = () => undefined;
    const bridge = {
        platform,
        installRelease: vi.fn(
            () =>
                new Promise<ReleaseInstallResult>((resolve) => {
                    const next = results.shift();
                    if (next) resolve(next);
                    else finish = resolve;
                })
        ),
        onReleaseInstall: vi.fn((heard: (progress: ReleaseInstallProgress) => void) => {
            listener = heard;
            return () => {
                listener = null;
            };
        })
    } satisfies DesktopReleaseInstaller;
    (window as { polarisDesktop?: unknown }).polarisDesktop = bridge;
    return {
        bridge,
        progress: (progress: Omit<ReleaseInstallProgress, "url">) => listener?.({ url: URL_EXE, ...progress }),
        finish: (result: ReleaseInstallResult) => finish(result)
    };
}

describe("desktopReleaseInstallable", () => {
    const bridge = (platform: string, install = true): DesktopReleaseInstaller => ({
        platform,
        ...(install ? { installRelease: async () => ({ ok: false, reason: "refused" }) } : {})
    });

    it("takes the terminal's installer for the system the app runs on", () => {
        expect(desktopReleaseInstallable(bridge("win32"), "terminal", "PolarisTerminalSetup.exe")).toBe(true);
        expect(desktopReleaseInstallable(bridge("darwin"), "terminal", "PolarisTerminal.dmg")).toBe(true);
        expect(desktopReleaseInstallable(bridge("linux"), "terminal", "PolarisTerminal-x86_64.AppImage")).toBe(
            true
        );
        expect(desktopReleaseInstallable(bridge("win32"), "terminal", "PolarisTerminal.dmg")).toBe(false);
    });

    it("takes the Stream Deck plugin, never on Linux", () => {
        expect(desktopReleaseInstallable(bridge("win32"), "streamdeck", "polaris.streamDeckPlugin")).toBe(true);
        expect(desktopReleaseInstallable(bridge("linux"), "streamdeck", "polaris.streamDeckPlugin")).toBe(false);
    });

    it("leaves the browser's guide for what the app cannot start, outside the app and in an older one", () => {
        expect(desktopReleaseInstallable(bridge("win32"), "desktop", "Polaris-Setup.exe")).toBe(false);
        expect(desktopReleaseInstallable(bridge("win32"), "extension-chromium", "polaris-chrome.zip")).toBe(false);
        expect(desktopReleaseInstallable(bridge("win32"), "companion", "polaris.tgz")).toBe(false);
        expect(desktopReleaseInstallable(null, "terminal", "PolarisTerminalSetup.exe")).toBe(false);
        expect(desktopReleaseInstallable(bridge("win32", false), "terminal", "PolarisTerminalSetup.exe")).toBe(false);
    });
});

describe("DownloadWithGuide", () => {
    it("is a plain download with the browser's guide in a browser", () => {
        render(terminalButton());
        const link = screen.getByRole("link", { name: "Download" });
        expect(link.getAttribute("href")).toBe(URL_EXE);
        expect(link.hasAttribute("download")).toBe(true);
        fireEvent.click(link);
        expect(screen.getByRole("dialog", { name: en.downloads.guide.title })).toBeTruthy();
    });

    it("stays the browser's download in a desktop app older than the install", () => {
        (window as { polarisDesktop?: unknown }).polarisDesktop = { platform: "win32" };
        render(terminalButton());
        expect(screen.getByRole("link", { name: "Download" })).toBeTruthy();
    });

    it("stays the browser's download for another system's file", () => {
        desktopWith([], "win32");
        render(terminalButton("PolarisTerminal.dmg"));
        expect(screen.getByRole("link", { name: "Download" })).toBeTruthy();
    });

    it("has the app download, check and install it, showing each step and the result", async () => {
        const desktop = desktopWith([]);
        render(terminalButton());
        expect(screen.queryByRole("link", { name: "Download" })).toBeNull();
        fireEvent.click(screen.getByRole("button", { name: "Download" }));
        expect(desktop.bridge.installRelease).toHaveBeenCalledWith({ url: URL_EXE });
        expect(screen.getByRole("dialog", { name: "Installing Polaris Terminal" })).toBeTruthy();

        act(() => desktop.progress({ step: "download", received: 512 * 1024, total: 1024 * 1024 }));
        expect(screen.getByText("Downloading PolarisTerminalSetup.exe")).toBeTruthy();
        expect(screen.getByText("512 KB of 1 MB")).toBeTruthy();
        act(() => desktop.progress({ step: "verify" }));
        expect(screen.getByText(auto.steps.verify)).toBeTruthy();

        await act(async () => desktop.finish({ ok: true, outcome: "installed", file: "PolarisTerminalSetup.exe" }));
        expect(screen.getByRole("dialog", { name: "Polaris Terminal is installed" })).toBeTruthy();
        expect(screen.getByText(en.downloads.guide.items.terminal.use)).toBeTruthy();
        // The browser's guide is not what this shows.
        expect(screen.queryByText(en.downloads.guide.title)).toBeNull();
    });

    it("says what went wrong and tries again", async () => {
        const desktop = desktopWith([
            { ok: false, reason: "checksum" },
            { ok: true, outcome: "installed", file: "PolarisTerminalSetup.exe" }
        ]);
        render(terminalButton());
        await act(async () => fireEvent.click(screen.getByRole("button", { name: "Download" })));
        expect(screen.getByRole("dialog", { name: "Polaris Terminal did not install" })).toBeTruthy();
        expect(screen.getByText(auto.reasons.checksum)).toBeTruthy();
        expect(screen.getByRole("link", { name: auto.manual }).getAttribute("href")).toBe(URL_EXE);
        await act(async () => fireEvent.click(screen.getByRole("button", { name: auto.retry })));
        expect(desktop.bridge.installRelease).toHaveBeenCalledTimes(2);
        expect(screen.getByRole("dialog", { name: "Polaris Terminal is installed" })).toBeTruthy();
    });

    it("falls back to the browser's download and guide for a file the app turns down", async () => {
        desktopWith([{ ok: false, reason: "unsupported" }]);
        const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
        render(terminalButton());
        await act(async () => fireEvent.click(screen.getByRole("button", { name: "Download" })));
        expect(click).toHaveBeenCalledTimes(1);
        expect(screen.getByRole("dialog", { name: en.downloads.guide.title })).toBeTruthy();
        click.mockRestore();
    });
});

describe("catalogs", () => {
    it("gives every auto-install sentence in every locale", () => {
        const keys = (value: unknown, prefix = ""): string[] =>
            typeof value === "string"
                ? [prefix]
                : Object.entries(value as Record<string, unknown>).flatMap(([key, child]) =>
                      keys(child, prefix ? `${prefix}.${key}` : key)
                  );
        expect(keys(es.downloads.guide.auto).sort()).toEqual(keys(auto).sort());
    });
});
