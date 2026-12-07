/**
 * The launcher's own panel ranks Polaris's results, the system commands and
 * the programs on this computer as one list (Raycast's root search): a program
 * named what was typed leads a Polaris page that only mentions it (BUG-0288).
 * Electron and the modules around the launcher are stand-ins; no window,
 * program or server is real.
 */

import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const RESOURCES = [
    { id: "w1", kind: "page", label: "Webhooks", context: "Discord and Slack notifications", href: "/account/notifications" },
    { id: "b1", kind: "service", label: "Discord bot", context: "Prod", href: "/apps/deploy/b1" },
    { id: "c1", kind: "service", label: "Chat relay", context: "Vesktop bridge", href: "/apps/deploy/c1" }
];

type Handler = (event: unknown, ...args: unknown[]) => unknown;
const handlers = new Map<string, Handler>();
const windows: FakeWindow[] = [];

class FakeWindow extends EventEmitter {
    static getFocusedWindow = vi.fn(() => null);
    visible = false;
    destroyed = false;
    webContents = Object.assign(new EventEmitter(), {
        send: vi.fn(),
        focus: vi.fn(),
        setWindowOpenHandler: vi.fn()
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
    ipcMain: { handle: vi.fn((channel: string, handler: Handler) => handlers.set(channel, handler)) },
    net: { fetch: vi.fn(async () => Response.json({ resources: RESOURCES })) },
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
vi.mock("../../src/main/notices", () => ({ showNotice: vi.fn() }));

const launcher = await import("../../src/main/launcher");
const apps = await import("../../src/main/launcher-apps");

type Row = { kind: string; title: string; };

const DISCORD = { label: "Discord", path: "C:/menu/Discord.lnk" };
const CANARY = { label: "Discord Canary", path: "C:/menu/Discord Canary.lnk" };
const CHAT = { label: "Chat client", path: "C:/menu/Chat client.lnk", aliases: ["vesktop.exe"] };

/** The own panel's rows for `text`, as the window asks for them. */
async function ask(text: string): Promise<Row[]> {
    const window = windows[0];
    if (!window) throw new Error("No launcher window was made.");
    const query = handlers.get("launcher:query");
    if (!query) throw new Error("The query handler was not registered.");
    const event = { sender: window.webContents, senderFrame: { parent: null, url: "file:///launcher/index.html" } };
    const answer = (await query(event, text)) as { rows: Row[] };
    return answer.rows;
}

const titles = (rows: Row[]) => rows.filter((row) => row.kind !== "polar" && row.kind !== "web").map((row) => row.title);

beforeEach(async () => {
    vi.useFakeTimers();
    windows.length = 0;
    vi.mocked(apps.listedApps).mockReturnValue([CANARY, DISCORD, CHAT] as never);
    launcher.startLauncher({ server: () => "https://polaris.example.test", showPolaris: vi.fn() });
    await vi.advanceTimersByTimeAsync(launcher.WARM_DELAY_MS);
});

afterEach(() => {
    launcher.stopLauncher();
    vi.useRealTimers();
});

describe("one ranking across Polaris and this computer", () => {
    it("lists the installed program named what was typed first, above a page that only mentions it", async () => {
        const rows = titles(await ask("discord"));
        expect(rows[0]).toBe("Discord");
        expect(rows.indexOf("Discord bot")).toBeLessThan(rows.indexOf("Webhooks"));
        expect(rows.indexOf("Discord Canary")).toBeLessThan(rows.indexOf("Webhooks"));
        expect(rows).toContain("Webhooks");
    });

    it("finds a program by its file name above a page found by its description, and keeps the pages when no program matches", async () => {
        // An alias is a name of the program; a description is not.
        expect(titles(await ask("vesktop"))).toEqual(["Chat client", "Chat relay"]);
        expect(titles(await ask("slack"))).toEqual(["Webhooks"]);
    });
});
