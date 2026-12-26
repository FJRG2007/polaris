/**
 * The launcher opens on the first press as fast as on the second: its window
 * is made hidden shortly after start and kept, instead of being made on the
 * press and destroyed after a while hidden. Electron and the modules around the
 * launcher are stand-ins; no window, key or process is real.
 */

import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const windows: FakeWindow[] = [];

class FakeWindow extends EventEmitter {
    static getFocusedWindow = vi.fn(() => null);
    visible = false;
    destroyed = false;
    webContents = Object.assign(new EventEmitter(), {
        send: vi.fn(),
        focus: vi.fn(),
        insertCSS: vi.fn(() => Promise.resolve("")),
        setWindowOpenHandler: vi.fn(),
        getZoomFactor: vi.fn(() => 1),
        executeJavaScript: vi.fn(() => Promise.resolve({ width: 800, height: 600, dpr: 1 }))
    });
    constructor(readonly options: { webPreferences?: Record<string, unknown> } = {}) {
        super();
        windows.push(this);
    }
    setAlwaysOnTop = vi.fn();
    setVisibleOnAllWorkspaces = vi.fn();
    setBounds = vi.fn();
    getBounds = vi.fn(() => ({ x: 0, y: 0, width: 800, height: 600 }));
    loadURL = vi.fn(() => Promise.resolve());
    loadFile = vi.fn(() => Promise.resolve());
    focus = vi.fn();
    removeMenu = vi.fn();
    minimize = vi.fn();
    restore = vi.fn();
    show(): void {
        this.visible = true;
    }
    hide(): void {
        this.visible = false;
    }
    isVisible(): boolean {
        return this.visible;
    }
    isFocused(): boolean {
        return this.visible;
    }
    isDestroyed(): boolean {
        return this.destroyed;
    }
    destroy(): void {
        this.destroyed = true;
        this.emit("closed");
    }
}

vi.mock("electron", () => ({
    app: { getFileIcon: vi.fn(), getPath: vi.fn(() => "") },
    nativeImage: { createFromPath: vi.fn() },
    BrowserWindow: FakeWindow,
    clipboard: { readText: vi.fn(() => "") },
    ipcMain: { handle: vi.fn() },
    net: {},
    powerMonitor: { getSystemIdleTime: vi.fn(() => 0) },
    safeStorage: { isEncryptionAvailable: vi.fn(() => false) },
    screen: {
        getCursorScreenPoint: vi.fn(() => ({ x: 0, y: 0 })),
        getDisplayNearestPoint: vi.fn(() => ({ workArea: { x: 0, y: 0, width: 800, height: 600 } })),
        getAllDisplays: vi.fn(() => [{ id: 1, bounds: { x: 0, y: 0, width: 800, height: 600 }, workArea: { x: 0, y: 0, width: 800, height: 600 } }]),
        getPrimaryDisplay: vi.fn(() => ({ id: 1 })),
        on: vi.fn(),
        removeListener: vi.fn()
    },
    session: { defaultSession: { fetch: vi.fn(() => Promise.resolve({ status: 404, body: null })) } },
    shell: {}
}));
vi.mock("../../src/main/settings", () => ({
    toggle: vi.fn((name: string) => name === "launcher"),
    launcherBinding: vi.fn(() => "Alt+Space"),
    launcherEngine: vi.fn(() => "google"),
    launcherClipboardKeep: vi.fn(() => "day")
}));
vi.mock("../../src/main/call-hotkeys", () => ({ holdGlobalKey: vi.fn(() => () => undefined) }));
vi.mock("../../src/main/launcher-apps", () => ({
    installedApps: vi.fn(() => []),
    listedApps: vi.fn(() => []),
    installedAppsRead: vi.fn(() => Promise.resolve()),
    openListedApp: vi.fn(() => false),
    installedGames: vi.fn(() => [])
}));
vi.mock("../../src/main/game-detect", async (original) => ({ ...(await original<typeof import("../../src/main/game-detect")>()), runningPrograms: vi.fn(() => Promise.resolve([])) }));
vi.mock("../../src/main/open-external", () => ({ openExternal: vi.fn() }));
vi.mock("../../src/main/perf-watch", () => ({ perfEvent: vi.fn() }));

const perf = await import("../../src/main/perf-watch");
const launcher = await import("../../src/main/launcher");
const electron = await import("electron");
const apps = await import("../../src/main/launcher-apps");

/** The one window made, which every test here expects to exist. */
function first(): FakeWindow {
    const made = windows[0];
    if (!made) throw new Error("No launcher window was made.");
    return made;
}

beforeEach(() => {
    vi.useFakeTimers();
    windows.length = 0;
});

afterEach(() => {
    launcher.stopLauncher();
    vi.useRealTimers();
});

describe("the launcher window", () => {
    it("is made hidden shortly after start, before anybody presses the key", async () => {
        launcher.startLauncher({ server: () => null, showPolaris: vi.fn() });
        expect(windows).toHaveLength(0);
        await vi.advanceTimersByTimeAsync(launcher.WARM_DELAY_MS);
        expect(windows).toHaveLength(1);
        expect(first().isVisible()).toBe(false);
    });

    it("opens a panel-sized window on the display under the pointer, again when the first set did not take, and follows a display change", async () => {
        const wide = { id: 1, scaleFactor: 1, bounds: { x: 0, y: 0, width: 5120, height: 1440 }, workArea: { x: 0, y: 0, width: 5120, height: 1392 } };
        const above = { id: 2, scaleFactor: 1.5, bounds: { x: 1957, y: -1080, width: 1920, height: 1080 }, workArea: { x: 1957, y: -1080, width: 1920, height: 1032 } };
        const onWide = { x: 2160, y: 336, width: 800, height: 720 };
        const onAbove = { x: 2517, y: -924, width: 800, height: 720 };
        vi.mocked(electron.screen.getDisplayNearestPoint).mockReturnValue(wide as never);
        launcher.startLauncher({ server: () => null, showPolaris: vi.fn() });
        await vi.advanceTimersByTimeAsync(launcher.WARM_DELAY_MS);
        const made = first();
        made.emit("ready-to-show");
        // Sized by another display's scale factor once moved.
        made.getBounds.mockReturnValueOnce({ ...onWide, width: 1200 }).mockReturnValue(onWide);
        launcher.toggleLauncher();
        expect(made.setBounds.mock.calls).toEqual([[onWide]]);
        made.setBounds.mockClear();
        made.getBounds.mockReturnValueOnce(onWide).mockReturnValue(onAbove);
        vi.mocked(electron.screen.getDisplayNearestPoint).mockReturnValue(above as never);
        const changed = vi.mocked(electron.screen.on).mock.calls.find(([name]) => name === "display-removed")?.[1] as () => void;
        changed();
        expect(made.setBounds.mock.calls).toEqual([[onAbove]]);
    });

    it("pins the panel in every page the window loads", async () => {
        launcher.startLauncher({ server: () => null, showPolaris: vi.fn() });
        await vi.advanceTimersByTimeAsync(launcher.WARM_DELAY_MS);
        const made = first();
        made.webContents.emit("did-finish-load");
        expect(made.webContents.insertCSS).toHaveBeenCalledWith(expect.stringContaining("left: min(50vw, 400px)"));
    });

    it("checks the window once it settles, sets the bounds again when they differ, and traces one line a show", async () => {
        const display = { id: 7, scaleFactor: 1.25, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 } };
        const wanted = { x: 560, y: 208, width: 800, height: 720 };
        vi.mocked(electron.screen.getDisplayNearestPoint).mockReturnValue(display as never);
        launcher.startLauncher({ server: () => null, showPolaris: vi.fn() });
        await vi.advanceTimersByTimeAsync(launcher.WARM_DELAY_MS);
        const made = first();
        made.emit("ready-to-show");
        made.getBounds.mockReturnValue(wanted);
        made.webContents.executeJavaScript.mockResolvedValueOnce({ width: 533, height: 480, dpr: 1.5 }).mockResolvedValue({ width: 800, height: 720, dpr: 1.25 });
        vi.mocked(perf.perfEvent).mockClear();
        launcher.toggleLauncher();
        made.setBounds.mockClear();
        await vi.advanceTimersByTimeAsync(5000);
        expect(made.setBounds.mock.calls).toEqual([[{ ...wanted, height: 719 }], [wanted]]);
        expect(vi.mocked(perf.perfEvent).mock.calls).toEqual([["launcher-show", {
            display: "7",
            screen: "0:0:1920:1080",
            work: "0:0:1920:1040",
            scale: "1.25",
            asked: "560:208:800:720",
            shown: "560:208:800:720",
            settled: "560:208:800:720",
            inner: "800:720",
            dpr: "1.25",
            zoom: "1",
            corrections: 1
        }]]);
        // Put away: nothing is asked of a window that is not shown.
        launcher.toggleLauncher();
        launcher.toggleLauncher();
        launcher.toggleLauncher();
        made.webContents.executeJavaScript.mockClear();
        await vi.advanceTimersByTimeAsync(5000);
        expect(made.webContents.executeJavaScript).not.toHaveBeenCalled();
    });

    it("shows the window already made on the first press, without making another", async () => {
        launcher.startLauncher({ server: () => null, showPolaris: vi.fn() });
        await vi.advanceTimersByTimeAsync(launcher.WARM_DELAY_MS);
        first().emit("ready-to-show");
        launcher.toggleLauncher();
        expect(windows).toHaveLength(1);
        expect(first().isVisible()).toBe(true);
    });

    it("is kept, not destroyed, however long it stays hidden", async () => {
        launcher.startLauncher({ server: () => null, showPolaris: vi.fn() });
        await vi.advanceTimersByTimeAsync(launcher.WARM_DELAY_MS);
        first().emit("ready-to-show");
        launcher.toggleLauncher();
        launcher.toggleLauncher();
        expect(first().isVisible()).toBe(false);
        await vi.advanceTimersByTimeAsync(60 * 60_000);
        expect(first().isDestroyed()).toBe(false);
        launcher.toggleLauncher();
        expect(windows).toHaveLength(1);
        expect(first().isVisible()).toBe(true);
    });

    it("opens once it has drawn when the key is pressed during the warm-up", async () => {
        launcher.startLauncher({ server: () => null, showPolaris: vi.fn() });
        await vi.advanceTimersByTimeAsync(launcher.WARM_DELAY_MS);
        launcher.toggleLauncher();
        expect(windows).toHaveLength(1);
        expect(first().isVisible()).toBe(false);
        first().emit("ready-to-show");
        expect(first().isVisible()).toBe(true);
    });

    it("hands the keyboard to the page each time it is shown, not only the window", async () => {
        launcher.startLauncher({ server: () => null, showPolaris: vi.fn() });
        await vi.advanceTimersByTimeAsync(launcher.WARM_DELAY_MS);
        first().emit("ready-to-show");
        expect(first().removeMenu).toHaveBeenCalled();
        launcher.toggleLauncher();
        expect(first().focus).toHaveBeenCalled();
        expect(first().webContents.focus).toHaveBeenCalledTimes(1);
        launcher.toggleLauncher();
        launcher.toggleLauncher();
        expect(first().webContents.focus).toHaveBeenCalledTimes(2);
        first().emit("focus");
        expect(first().webContents.focus).toHaveBeenCalledTimes(3);
    });

    it("tells the page when it is put away by a lost focus, so the next open is fresh", async () => {
        launcher.startLauncher({ server: () => null, showPolaris: vi.fn() });
        await vi.advanceTimersByTimeAsync(launcher.WARM_DELAY_MS);
        first().emit("ready-to-show");
        launcher.toggleLauncher();
        first().webContents.send.mockClear();
        first().emit("blur");
        expect(first().isVisible()).toBe(false);
        expect(first().webContents.send).toHaveBeenCalledWith("launcher:hidden");
        launcher.toggleLauncher();
        expect(first().webContents.send).toHaveBeenLastCalledWith("launcher:opened", "");
        expect(first().webContents.focus).toHaveBeenCalledTimes(2);
    });

    it("opens from the main window with what was typed there, and a second ask keeps it up", async () => {
        launcher.startLauncher({ server: () => null, showPolaris: vi.fn() });
        await vi.advanceTimersByTimeAsync(launcher.WARM_DELAY_MS);
        first().emit("ready-to-show");
        expect(launcher.showLauncher("notes")).toBe(true);
        expect(first().isVisible()).toBe(true);
        expect(first().webContents.send).toHaveBeenLastCalledWith("launcher:opened", "notes");
        // Unlike the key, a second ask never puts it away.
        expect(launcher.showLauncher("")).toBe(true);
        expect(first().isVisible()).toBe(true);
        expect(first().webContents.send).toHaveBeenLastCalledWith("launcher:opened", "");
    });

    it("opens from the main window once it has drawn when asked during the warm-up", async () => {
        launcher.startLauncher({ server: () => null, showPolaris: vi.fn() });
        expect(launcher.showLauncher("deploy")).toBe(true);
        expect(windows).toHaveLength(1);
        expect(first().isVisible()).toBe(false);
        first().emit("ready-to-show");
        expect(first().isVisible()).toBe(true);
        expect(first().webContents.send).toHaveBeenLastCalledWith("launcher:opened", "deploy");
    });

    it("never reads the program list on a press, only after the window is put away", async () => {
        launcher.startLauncher({ server: () => null, showPolaris: vi.fn() });
        await vi.advanceTimersByTimeAsync(launcher.WARM_DELAY_MS);
        first().emit("ready-to-show");
        vi.mocked(apps.installedApps).mockClear();
        launcher.toggleLauncher();
        expect(apps.installedApps).not.toHaveBeenCalled();
        launcher.toggleLauncher();
        expect(apps.installedApps).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(launcher.REFRESH_AFTER_HIDE_MS);
        expect(apps.installedApps).toHaveBeenCalledTimes(1);
    });

    it("keeps its hidden page unthrottled, so the first open after idle is not cold", async () => {
        launcher.startLauncher({ server: () => null, showPolaris: vi.fn() });
        await vi.advanceTimersByTimeAsync(launcher.WARM_DELAY_MS);
        expect(first().options.webPreferences?.backgroundThrottling).toBe(false);
    });
});
