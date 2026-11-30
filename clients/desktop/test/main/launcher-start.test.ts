/**
 * Enter on a launcher row starts the program outside Polaris's process tree,
 * through the desktop's Explorer, for every kind of row: a store's launch link
 * (Steam, Epic, Ubisoft), a packaged app, a program with its launcher's
 * arguments, a shortcut. A start that cannot happen is answered with a
 * sentence, never with nothing (BUG-0164).
 */

import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({
    app: { getPath: vi.fn(() => "") },
    shell: { readShortcutLink: vi.fn(), openPath: vi.fn(), openExternal: vi.fn(), writeShortcutLink: vi.fn() }
}));

const { commandArg, startListedApp } = await import("../../src/main/launcher-apps");
const { ShellUnavailable } = await import("../../src/main/default-browser");
type StartSystem = import("../../src/main/launcher-apps").StartSystem;
type InstalledApp = import("../../src/main/launcher-apps").InstalledApp;

/** A system that records what it was asked and starts nothing. */
function recorder(options: { registered?: boolean; exists?: boolean; shell?: () => Promise<void>; } = {}) {
    const calls: string[] = [];
    const system: StartSystem = {
        shellStart: async (target) => {
            calls.push(`explorer ${target}`);
            await options.shell?.();
        },
        openExternal: async (uri) => void calls.push(`openExternal ${uri}`),
        openPath: async (path) => {
            calls.push(`openPath ${path}`);
            return "";
        },
        shortcut: (file, args, cwd) => {
            calls.push(`shortcut ${file} | ${args.map(commandArg).join(" ")} | ${cwd ?? ""}`);
            return "C:\\Fixture\\launch\\fixture.lnk";
        },
        schemeRegistered: async (scheme) => {
            calls.push(`scheme ${scheme}`);
            return options.registered ?? true;
        },
        run: async (file) => {
            calls.push(`run ${file}`);
            return true;
        },
        exists: async () => options.exists ?? true
    };
    return { calls, system };
}

const STEAM: InstalledApp = { label: "Fixture Game", path: "steam:1234567", launch: { kind: "uri", uri: "steam://rungameid/1234567" } };
const EPIC: InstalledApp = {
    label: "Fortnite",
    path: "epic:Fortnite",
    launch: { kind: "uri", uri: "com.epicgames.launcher://apps/fixturens%3Afixtureitem%3AFixtureApp?action=launch&silent=true" }
};
const UBISOFT: InstalledApp = { label: "Fixture Ubisoft Game", path: "ubisoft:1234", launch: { kind: "uri", uri: "uplay://launch/1234" } };

describe("Enter on a store game", () => {
    for (const game of [STEAM, EPIC, UBISOFT]) {
        it(`hands ${game.path}'s launch link to Explorer, after checking its store is there`, async () => {
            const { calls, system } = recorder();
            expect(await startListedApp(game, system)).toBeNull();
            const uri = (game.launch as { uri: string; }).uri;
            expect(calls).toEqual([`scheme ${uri.slice(0, uri.indexOf(":"))}`, `explorer ${uri}`]);
        });
    }

    it("says the store is missing instead of doing nothing", async () => {
        const { calls, system } = recorder({ registered: false });
        expect(await startListedApp(EPIC, system)).toBe("The Epic Games Launcher isn't installed, so Fortnite can't be started from here.");
        expect(calls.some((call) => call.startsWith("explorer"))).toBe(false);
    });

    it("falls back to the system's handler when Explorer cannot take the link", async () => {
        const { calls, system } = recorder({ shell: () => Promise.reject(new ShellUnavailable("comma")) });
        expect(await startListedApp(STEAM, system)).toBeNull();
        expect(calls.at(-1)).toBe("openExternal steam://rungameid/1234567");
    });

    it("says it could not start one when Explorer itself failed", async () => {
        const { system } = recorder({ shell: () => Promise.reject(new Error("spawn EPERM")) });
        expect(await startListedApp(STEAM, system)).toBe("Polaris couldn't start Fixture Game.");
    });

    it("never starts a link it did not make", async () => {
        const { calls, system } = recorder();
        const forged: InstalledApp = { label: "Forged", path: "steam:1", launch: { kind: "uri", uri: "steam://run/1//-fixture" } };
        expect(await startListedApp(forged, system)).toBe("Polaris couldn't start Forged.");
        expect(calls).toEqual([]);
    });
});

describe("Enter on a program", () => {
    it("starts a launcher's program with its arguments through a shortcut Explorer opens", async () => {
        const { calls, system } = recorder();
        const game: InstalledApp = {
            label: "Fixture Rockstar Game",
            path: "program:c:\\fixture\\game\\game.exe",
            launch: { kind: "exe", path: "C:\\Fixture\\Launcher\\Launcher.exe", cwd: "C:\\Fixture\\Launcher", args: ["-launchTitleInFolder", "C:\\Fixture\\Fixture Game"] }
        };
        expect(await startListedApp(game, system)).toBeNull();
        expect(calls).toEqual([
            "shortcut C:\\Fixture\\Launcher\\Launcher.exe | -launchTitleInFolder \"C:\\Fixture\\Fixture Game\" | C:\\Fixture\\Launcher",
            "explorer C:\\Fixture\\launch\\fixture.lnk"
        ]);
    });

    it("says a program that is gone is gone", async () => {
        const { calls, system } = recorder({ exists: false });
        const game: InstalledApp = { label: "Fixture GOG Game", path: "gog:1", launch: { kind: "exe", path: "C:\\Fixture\\game.exe", cwd: "C:\\Fixture" } };
        expect(await startListedApp(game, system)).toBe("Fixture GOG Game isn't there anymore. It may have been uninstalled.");
        expect(calls).toEqual([]);
    });

    it("opens a packaged app and a shortcut through Explorer too", async () => {
        const { calls, system } = recorder();
        expect(await startListedApp({ label: "Fixture Xbox Game", path: "packaged:Fixture.Game_fixture!App", launch: { kind: "packaged", id: "Fixture.Game_fixture!App" } }, system)).toBeNull();
        expect(await startListedApp({ label: "Fixture App", path: "C:\\Fixture\\Start Menu\\Fixture App.lnk" }, system)).toBeNull();
        expect(calls).toEqual(["explorer shell:AppsFolder\\Fixture.Game_fixture!App", "explorer C:\\Fixture\\Start Menu\\Fixture App.lnk"]);
    });

    it("opens a shortcut Explorer cannot take (a comma in its name) in place", async () => {
        const { calls, system } = recorder({ shell: () => Promise.reject(new ShellUnavailable("comma")) });
        expect(await startListedApp({ label: "Fixture, App", path: "C:\\Fixture\\Fixture, App.lnk" }, system)).toBeNull();
        expect(calls.at(-1)).toBe("openPath C:\\Fixture\\Fixture, App.lnk");
    });
});
