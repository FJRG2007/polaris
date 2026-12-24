/**
 * The restart into an installed update opens the app again on every path
 * (docs/bugs/desktop-and-clients/BUG-0129, BUG-0130, BUG-0131): on Windows it is asked of Squirrel's
 * Update.exe directly, so a newer download still in flight cannot refuse it the
 * way Electron's `quitAndInstall()` does; the installer fallback runs without
 * `--silent`, which would leave the app closed; and each step leaves a line in
 * `perf.log` that says which way the update went.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const electron = vi.hoisted(() => ({
    fetch: vi.fn(),
    listeners: new Map<string, (...args: unknown[]) => void>(),
    setFeedURL: vi.fn(),
    checkForUpdates: vi.fn(),
    quitAndInstall: vi.fn(),
    quit: vi.fn(),
    relaunch: vi.fn()
}));

vi.mock("electron", () => ({
    app: {
        isPackaged: true,
        getVersion: () => "0.1.1",
        getPath: () => "C:/temp",
        on: () => undefined,
        quit: electron.quit,
        relaunch: electron.relaunch
    },
    powerMonitor: { on: () => undefined },
    net: { fetch: electron.fetch },
    autoUpdater: {
        on: (name: string, listener: (...args: unknown[]) => void) => electron.listeners.set(name, listener),
        setFeedURL: electron.setFeedURL,
        checkForUpdates: electron.checkForUpdates,
        quitAndInstall: electron.quitAndInstall
    }
}));
vi.mock("node:fs", async (actual) => ({ ...(await actual<object>()), existsSync: () => true }));
const child = vi.hoisted(() => ({ spawn: vi.fn() }));
vi.mock("node:child_process", async (actual) => ({ ...(await actual<object>()), spawn: child.spawn }));
vi.mock("../../src/main/mac-signature", () => ({ developerSigned: async () => true }));
const setup = vi.hoisted(() => ({ downloadSetup: vi.fn() }));
vi.mock("../../src/main/setup-install", async (actual) => ({ ...(await actual<object>()), downloadSetup: setup.downloadSetup }));
const perf = vi.hoisted(() => ({ perfEvent: vi.fn() }));
vi.mock("../../src/main/perf-watch", () => ({ perfEvent: perf.perfEvent }));
const relaunch = vi.hoisted(() => ({ markRelaunch: vi.fn() }));
vi.mock("../../src/main/relaunch", () => ({ markRelaunch: relaunch.markRelaunch }));

const { SETUP_ARGS, keepHiddenOnRestart, squirrelRestart, watchForUpdates } = await import("../../src/main/updates");
const { UpdateReadyState } = await import("../../src/main/update-ready");

const release = (tag: string) => ({ tag_name: tag, draft: false, prerelease: false, assets: [] });
const answers = (body: unknown) => electron.fetch.mockResolvedValue({ ok: true, json: async () => body });
const spawned = () => ({ unref: vi.fn() });
const steps = () => perf.perfEvent.mock.calls.filter(([event]) => event === "app-update").map(([, fields]) => fields.step);

const platform = process.platform;
const execPath = process.execPath;

beforeEach(() => {
    electron.fetch.mockReset();
    electron.listeners.clear();
    vi.clearAllMocks();
    child.spawn.mockImplementation(spawned);
    Object.defineProperty(process, "platform", { value: "win32" });
    Object.defineProperty(process, "execPath", { value: "C:\\Users\\someone\\AppData\\Local\\polaris\\app-0.1.1\\polaris.exe" });
});

afterEach(() => {
    Object.defineProperty(process, "platform", { value: platform });
    Object.defineProperty(process, "execPath", { value: execPath });
});

describe("restarting into an installed update", () => {
    it("asks Squirrel's Update.exe to open the new version once this process ends", () => {
        const { command, args } = squirrelRestart("C:\\Apps\\polaris\\app-0.1.1\\polaris.exe");
        expect(command.replace(/\\/g, "/")).toMatch(/\/polaris\/Update\.exe$/);
        expect(args).toEqual(["--processStartAndWait", "polaris.exe"]);
    });

    it("hands start arguments on to the new version", () => {
        const { args } = squirrelRestart("C:\\Apps\\polaris\\app-0.1.1\\polaris.exe", ["--hidden", "--updated-in-background"]);
        expect(args).toEqual(["--processStartAndWait", "polaris.exe", "--process-start-args", "--hidden --updated-in-background"]);
    });

    it("restarts into the tray while asked to, and in front again once that is cleared", async () => {
        answers([release("desktop-v0.1.3")]);
        const found = vi.fn();
        const first = watchForUpdates(found);
        await first.installing;
        electron.listeners.get("update-downloaded")?.();
        await first.installed;
        const update = found.mock.calls[0]?.[0];
        keepHiddenOnRestart(true);
        update.restart();
        expect(child.spawn.mock.calls[0]?.[1]).toEqual(["--processStartAndWait", "polaris.exe", "--process-start-args", "--hidden --updated-in-background"]);
        keepHiddenOnRestart(false);
        update.restart();
        expect(child.spawn.mock.calls[1]?.[1]).toEqual(["--processStartAndWait", "polaris.exe"]);
    });

    it("reopens on Windows without Electron's quitAndInstall, which refuses while a newer download runs", async () => {
        answers([release("desktop-v0.1.3")]);
        const found = vi.fn();
        const first = watchForUpdates(found);
        await first.installing;
        electron.listeners.get("update-downloaded")?.();
        await first.installed;
        // A newer release turns up and Squirrel is downloading it when the restart is pressed.
        answers([release("desktop-v0.1.4")]);
        await first.checkNow();
        const update = found.mock.calls[0]?.[0];
        update.restart();
        expect(electron.quitAndInstall).not.toHaveBeenCalled();
        expect(child.spawn).toHaveBeenCalledTimes(1);
        const [command, args, options] = child.spawn.mock.calls[0] ?? [];
        expect(String(command).replace(/\\/g, "/")).toMatch(/\/polaris\/Update\.exe$/);
        expect(args).toEqual(["--processStartAndWait", "polaris.exe"]);
        // Detached, so it outlives this process and is not killed with it.
        expect(options).toMatchObject({ detached: true });
        expect(electron.quit).toHaveBeenCalledTimes(1);
        expect(relaunch.markRelaunch).toHaveBeenCalledWith("update");
        expect(steps()).toEqual(expect.arrayContaining(["found", "installed", "restart"]));
    });

    it("stays open and says why when Update.exe cannot be started", async () => {
        child.spawn.mockImplementation(() => {
            throw new Error("spawn EACCES");
        });
        answers([release("desktop-v0.1.3")]);
        const found = vi.fn();
        const first = watchForUpdates(found);
        await first.installing;
        electron.listeners.get("update-downloaded")?.();
        const state = new UpdateReadyState(() => undefined);
        state.found(found.mock.calls[0]?.[0]);
        const outcome = state.install();
        expect(outcome.ok).toBe(false);
        expect(outcome.ok ? "" : outcome.error).toMatch(/Try again/);
        expect(electron.quit).not.toHaveBeenCalled();
        expect(steps()).toContain("restart-failed");
    });

    it("keeps quitAndInstall on macOS, where Squirrel.Mac applies the update as the app quits", async () => {
        Object.defineProperty(process, "platform", { value: "darwin" });
        answers([release("desktop-v0.1.3")]);
        const found = vi.fn();
        const first = watchForUpdates(found);
        await first.installing;
        electron.listeners.get("update-downloaded")?.();
        found.mock.calls[0]?.[0].restart();
        expect(electron.quitAndInstall).toHaveBeenCalledTimes(1);
        expect(child.spawn).not.toHaveBeenCalled();
    });

    it("runs the installer fallback without --silent, so the installer opens the new version", async () => {
        expect(SETUP_ARGS).not.toContain("--silent");
        setup.downloadSetup.mockResolvedValue("C:/temp/polaris-setup-x/Polaris-Setup.exe");
        answers([release("desktop-v0.1.3")]);
        const found = vi.fn();
        const first = watchForUpdates(found, vi.fn());
        await first.installing;
        electron.listeners.get("error")?.(new Error("locked"));
        await vi.waitFor(() => expect(found).toHaveBeenCalledTimes(1));
        found.mock.calls[0]?.[0].restart();
        const [command, args] = child.spawn.mock.calls[0] ?? [];
        expect(command).toBe("C:/temp/polaris-setup-x/Polaris-Setup.exe");
        expect(args).toEqual([]);
        expect(electron.quit).toHaveBeenCalledTimes(1);
        expect(steps()).toEqual(expect.arrayContaining(["squirrel-failed", "setup-ready", "restart"]));
    });

    it("tries a failed update again at once when asked, instead of waiting out the pause", async () => {
        setup.downloadSetup.mockRejectedValue(new Error("offline"));
        answers([release("desktop-v0.1.3")]);
        const failed = vi.fn();
        const first = watchForUpdates(vi.fn(), failed);
        await first.installing;
        electron.listeners.get("error")?.(new Error("locked"));
        await vi.waitFor(() => expect(failed).toHaveBeenCalledTimes(1));
        expect(steps()).toContain("setup-failed");
        electron.checkForUpdates.mockClear();
        expect(await first.checkNow()).toEqual({ kind: "available", version: "0.1.3" });
        expect(electron.checkForUpdates).not.toHaveBeenCalled();
        expect(await first.retry()).toEqual({ kind: "downloading", version: "0.1.3" });
        expect(electron.checkForUpdates).toHaveBeenCalledTimes(1);
    });
});
