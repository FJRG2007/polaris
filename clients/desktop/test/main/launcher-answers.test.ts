/**
 * A keystroke is answered from what the launcher holds, never after the network
 * or the disk: what was not there yet is announced once it arrives, so the
 * panel asks again. Electron and the modules around the launcher are stand-ins.
 */

import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { LAUNCHER_CHANNELS, type LauncherAnswer } from "../../src/shared/launcher";

const handlers = new Map<string, (...args: unknown[]) => unknown>();
const windows: FakeWindow[] = [];
let answerIndex: (response: Response) => void = () => undefined;
let givePicture: () => void = () => undefined;

class FakeWindow extends EventEmitter {
    static getFocusedWindow = vi.fn(() => null);
    visible = false;
    webContents = Object.assign(new EventEmitter(), {
        send: vi.fn(),
        focus: vi.fn(),
        insertCSS: vi.fn(() => Promise.resolve("")),
        setWindowOpenHandler: vi.fn(),
        getZoomFactor: vi.fn(() => 1),
        executeJavaScript: vi.fn(() => Promise.resolve(null)),
        mainFrame: { url: "file:///launcher.html", parent: null }
    });
    constructor() {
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
    isVisible = (): boolean => this.visible;
    isFocused = (): boolean => this.visible;
    isDestroyed = (): boolean => false;
    destroy = vi.fn();
}

vi.mock("electron", () => ({
    app: {
        getPath: vi.fn(() => "no-such-directory"),
        getFileIcon: vi.fn(
            () =>
                new Promise((resolve) => {
                    givePicture = () => resolve({ isEmpty: () => false, toDataURL: () => "data:image/png;base64,AAAA" });
                })
        )
    },
    nativeImage: { createFromPath: vi.fn() },
    BrowserWindow: FakeWindow,
    clipboard: { readText: vi.fn(() => Promise.resolve("")), writeText: vi.fn() },
    ipcMain: { handle: (channel: string, handler: (...args: unknown[]) => unknown) => handlers.set(channel, handler) },
    net: { fetch: () => new Promise<Response>((resolve) => (answerIndex = resolve)) },
    powerMonitor: { getSystemIdleTime: vi.fn(() => 0) },
    safeStorage: { isEncryptionAvailable: vi.fn(() => false) },
    screen: {
        getCursorScreenPoint: vi.fn(() => ({ x: 0, y: 0 })),
        getDisplayNearestPoint: vi.fn(() => ({ id: 1, scaleFactor: 1, bounds: { x: 0, y: 0, width: 800, height: 600 }, workArea: { x: 0, y: 0, width: 800, height: 600 } })),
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
const listed = [{ label: "Slow Picture", path: process.execPath, icon: process.execPath }];
vi.mock("../../src/main/launcher-apps", () => ({
    installedApps: vi.fn(() => listed),
    listedApps: vi.fn(() => listed),
    // Never read ahead here: the first search is the one that meets an unread picture.
    installedAppsRead: vi.fn(() => new Promise(() => undefined)),
    openListedApp: vi.fn(),
    installedGames: vi.fn(() => [])
}));
vi.mock("../../src/main/game-kinds", () => ({ gameKinds: vi.fn(() => new Map()), setGameKind: vi.fn() }));
vi.mock("../../src/main/game-detect", async (original) => ({ ...(await original<typeof import("../../src/main/game-detect")>()), runningPrograms: vi.fn(() => Promise.resolve([])) }));
vi.mock("../../src/main/open-external", () => ({ openExternal: vi.fn(), outsideAddress: vi.fn() }));
vi.mock("../../src/main/perf-watch", () => ({ perfEvent: vi.fn() }));

const launcher = await import("../../src/main/launcher");

describe("a keystroke in the launcher", () => {
    it("is answered before the index and the pictures, and says when they arrive", async () => {
        launcher.startLauncher({ server: () => "https://polaris.example", showPolaris: vi.fn() });
        launcher.toggleLauncher();
        const window = windows[0]!;
        window.emit("ready-to-show");
        const query = handlers.get(LAUNCHER_CHANNELS.query)!;
        const ask = () => query({ sender: window.webContents, senderFrame: window.webContents.mainFrame }, "slow") as Promise<LauncherAnswer>;
        const refreshed = () => window.webContents.send.mock.calls.filter(([channel]) => channel === LAUNCHER_CHANNELS.refreshed).length;

        const first = await ask();
        const app = first.rows.find((row) => row.kind === "app");
        expect(app?.title).toBe("Slow Picture");
        expect(app?.icon).toBeUndefined();
        expect(refreshed()).toBe(0);

        givePicture();
        answerIndex(Response.json({ resources: [{ id: "1", kind: "note", label: "Slow cooking", context: "Notes", href: "/notes/1" }] }));
        await vi.waitFor(() => expect(refreshed()).toBeGreaterThan(0));

        await vi.waitFor(async () => {
            const after = await ask();
            expect(after.rows.map((row) => row.title)).toContain("Slow cooking");
            expect(after.rows.find((row) => row.kind === "app")?.icon).toBe("data:image/png;base64,AAAA");
        });
        launcher.stopLauncher();
    });
});
