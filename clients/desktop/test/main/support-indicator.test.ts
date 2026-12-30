/** Get help's windows: the indicator follows the displays, and the prompt floats only while it asks (`main/support/electron`). */

import { EventEmitter } from "node:events";
import { SUPPORT_IPC } from "../../src/shared/support-ipc";
import { beforeEach, describe, expect, it, vi } from "vitest";

const ORIGIN = "https://polaris.example";
const ID = "11111111-1111-4111-8111-111111111111";

const fake = vi.hoisted(() => ({
    displays: [] as { id: number; workArea: { x: number; y: number; width: number; height: number; }; }[],
    textSize: 16,
    barsFail: false,
    barsSlow: false,
    bars: [] as unknown[],
    help: null as unknown,
    stream: null as unknown,
    screen: null as unknown,
    ipc: null as unknown
}));

class FakeWindow extends EventEmitter {
    dead = false;
    visible = false;
    isVisible = () => this.visible;
    onTop = false;
    bounds: unknown;
    webContents = Object.assign(new EventEmitter(), { kind: "", send: vi.fn(), mainFrame: {}, executeJavaScript: vi.fn(async () => undefined) });
    constructor(kind: string, bounds?: unknown) {
        super();
        this.webContents.kind = kind;
        this.bounds = bounds;
    }
    isDestroyed = () => this.dead;
    isMinimized = () => false;
    restore = vi.fn();
    show = vi.fn();
    focus = vi.fn();
    minimize = vi.fn();
    loadFile = vi.fn(async () => undefined);
    setBounds = (bounds: unknown) => void (this.bounds = bounds);
    setAlwaysOnTop = (on: boolean) => void (this.onTop = on);
    destroy(): void {
        this.dead = true;
        this.emit("closed");
    }
}

vi.mock("electron", async () => {
    const { EventEmitter: Emitter } = await import("node:events");
    fake.screen = Object.assign(new Emitter(), {
        getAllDisplays: () => fake.displays.map((display) => ({ ...display, label: "", size: display.workArea, scaleFactor: 1 })),
        getPrimaryDisplay: () => fake.displays[0]
    });
    fake.ipc = Object.assign(new Emitter(), { handle: () => undefined });
    const session = {
        cookies: new Emitter(),
        fetch: async (_url: string, init: { body?: string; }) => {
            const op = init.body ? (JSON.parse(init.body) as { op: string; }).op : "";
            const answers: Record<string, unknown> = {
                code: { code: { sessionId: ID, rendezvous: "1234", ticket: { token: "t", path: "/api/deploy/ws/support" } } },
                helper: { helper: null },
                end: { ended: true }
            };
            return new Response(JSON.stringify(answers[op] ?? {}));
        },
        setPermissionRequestHandler: () => undefined,
        setPermissionCheckHandler: () => undefined,
        setDisplayMediaRequestHandler: () => undefined
    };
    return {
        app: Object.assign(new Emitter(), { getVersion: () => "1" }),
        ipcMain: fake.ipc,
        powerMonitor: Object.assign(new Emitter(), { getSystemIdleState: () => "active" }),
        screen: fake.screen,
        session: { defaultSession: session, fromPartition: () => session },
        desktopCapturer: {},
        shell: {},
        systemPreferences: { getMediaAccessStatus: () => "granted" }
    };
});
vi.mock("../../src/main/settings", () => ({ textSize: () => fake.textSize }));
vi.mock("../../src/main/windows", () => ({
    kindOf: (contents: { kind: string; }) => contents.kind,
    openSupportWindow: () => (fake.help = new FakeWindow("support")),
    openSupportStream: () => (fake.stream = new FakeWindow("support-stream")),
    openSupportBar: (bounds: unknown) => {
        if (fake.barsFail) throw new Error("no window");
        const bar = new FakeWindow("support-bar", bounds);
        fake.bars.push(bar);
        // As `openSupportBar` does: shown first, then whoever else listens hears it.
        bar.once("ready-to-show", () => void (bar.visible = true));
        if (!fake.barsSlow) queueMicrotask(() => bar.emit("ready-to-show"));
        return bar;
    }
}));

const display = (id: number, width = 1920) => ({ id, workArea: { x: 0, y: 0, width, height: 1080 } });
const help = () => fake.help as FakeWindow;
const live = () => (fake.bars as FakeWindow[]).filter((bar) => !bar.dead);
const say = (window: FakeWindow, channel: string, value?: unknown) => (fake.ipc as EventEmitter).emit(channel, { sender: window.webContents }, value);

async function asking() {
    const support = await import("../../src/main/support/electron");
    support.startSupport({ server: () => ORIGIN, prepare: () => undefined, running: () => undefined, show: () => undefined, addresses: () => [], openAtLogin: () => undefined });
    support.openHelp();
    say(help(), SUPPORT_IPC.offer);
    await vi.waitFor(() => expect((fake.stream as FakeWindow | null)?.webContents.send).toHaveBeenCalled());
    say(fake.stream as FakeWindow, SUPPORT_IPC.event, { type: "authenticated" });
    await vi.waitFor(() => expect(help().onTop).toBe(true));
    return support;
}

beforeEach(() => {
    vi.resetModules();
    Object.assign(fake, { displays: [display(1)], textSize: 16, barsFail: false, barsSlow: false, bars: [], help: null, stream: null });
});

describe("the prompt", () => {
    it("stops floating however it ends", async () => {
        await asking();
        say(fake.stream as FakeWindow, SUPPORT_IPC.event, { type: "peer-left" });
        expect(help().onTop).toBe(false);
    });
});

describe("the indicator", () => {
    async function sharing() {
        const support = await asking();
        say(help(), SUPPORT_IPC.allow);
        await vi.waitFor(() => expect(help().minimize).toHaveBeenCalled());
        expect(live()).toHaveLength(1);
        return support;
    }

    it("moves with its display and joins a new one", async () => {
        const support = await sharing();
        fake.displays = [display(1, 1000)];
        (fake.screen as EventEmitter).emit("display-metrics-changed");
        expect(live()).toHaveLength(1);
        expect(live()[0]!.bounds).toEqual({ x: 310, y: 8, width: 380, height: 44 });
        fake.displays = [display(1), display(2)];
        (fake.screen as EventEmitter).emit("display-added");
        expect(live()).toHaveLength(2);
        expect(support.supportActive()).toBe(true);
        support.stopSupport();
        expect(live()).toHaveLength(0);
    });

    it("grows with the account's text size", async () => {
        const support = await sharing();
        fake.textSize = 24;
        support.followSupportTextSize();
        expect(live()[0]!.bounds).toMatchObject({ width: 570, height: 66 });
        support.stopSupport();
    });

    it.each([
        ["it cannot be opened on a new display", () => Object.assign(fake, { barsFail: true, displays: [display(1), display(2)] })],
        ["there is no display left to show it on", () => Object.assign(fake, { displays: [] })]
    ])("ends the session when %s", async (_name, change) => {
        const support = await sharing();
        change();
        (fake.screen as EventEmitter).emit("display-removed");
        await vi.waitFor(() => expect(support.supportActive()).toBe(false));
        expect(live()).toHaveLength(0);
    });

    it("carries on with the main display when the one being sent is unplugged", async () => {
        fake.displays = [display(1), display(2)];
        const support = await asking();
        say(help(), SUPPORT_IPC.allow);
        await vi.waitFor(() => expect(help().minimize).toHaveBeenCalled());
        const page = fake.stream as FakeWindow;
        say(page, SUPPORT_IPC.event, { type: "display", id: "2" });
        fake.displays = [display(1)];
        say(page, SUPPORT_IPC.event, { type: "capture-failed" });
        await vi.waitFor(() => expect(page.webContents.executeJavaScript).toHaveBeenLastCalledWith('window.startCapture("1")', true));
        expect(support.supportActive()).toBe(true);
        support.stopSupport();
    });
});

describe("capture and a bar that is still loading", () => {
    const page = () => fake.stream as FakeWindow;
    const captured = () => page().webContents.executeJavaScript;
    const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

    async function allowing() {
        const support = await asking();
        fake.barsSlow = true;
        say(help(), SUPPORT_IPC.allow);
        return support;
    }

    it("waits until the bar of every display is visible", async () => {
        fake.displays = [display(1), display(2)];
        const support = await allowing();
        live()[0]!.emit("ready-to-show");
        await settle();
        expect(captured()).not.toHaveBeenCalled();
        live()[1]!.emit("ready-to-show");
        await vi.waitFor(() => expect(captured()).toHaveBeenCalled());
        support.stopSupport();
    });

    it("waits for a display plugged in while the first bars were loading", async () => {
        const support = await allowing();
        fake.displays = [display(1), display(2)];
        (fake.screen as EventEmitter).emit("display-added");
        live()[0]!.emit("ready-to-show");
        await settle();
        expect(live()).toHaveLength(2);
        expect(captured()).not.toHaveBeenCalled();
        live()[1]!.emit("ready-to-show");
        await vi.waitFor(() => expect(captured()).toHaveBeenCalled());
        support.stopSupport();
    });

    it("keeps the bars there are, and does not switch to a new display before its bar", async () => {
        const support = await allowing();
        live()[0]!.emit("ready-to-show");
        await vi.waitFor(() => expect(captured()).toHaveBeenCalledTimes(1));
        const first = live()[0]!;
        page().webContents.send.mockClear();
        fake.displays = [display(1), display(2)];
        (fake.screen as EventEmitter).emit("display-added");
        (fake.screen as EventEmitter).emit("display-metrics-changed");
        say(page(), SUPPORT_IPC.event, { type: "display", id: "2" });
        await settle();
        expect(first.dead).toBe(false);
        expect(captured()).toHaveBeenCalledTimes(1);
        expect(page().webContents.send).not.toHaveBeenCalled();
        live()[1]!.emit("ready-to-show");
        await vi.waitFor(() => expect(captured()).toHaveBeenLastCalledWith('window.startCapture("2")', true));
        support.stopSupport();
    });

    it("is not ended by a display unplugged before its bar had drawn", async () => {
        const support = await allowing();
        live()[0]!.emit("ready-to-show");
        await vi.waitFor(() => expect(captured()).toHaveBeenCalled());
        fake.displays = [display(1), display(2)];
        (fake.screen as EventEmitter).emit("display-added");
        fake.displays = [display(1)];
        (fake.screen as EventEmitter).emit("display-removed");
        await settle();
        expect(support.supportActive()).toBe(true);
        support.stopSupport();
    });

    it("never starts when a bar fails to load", async () => {
        const support = await allowing();
        live()[0]!.webContents.emit("did-fail-load");
        await vi.waitFor(() => expect(support.supportActive()).toBe(false));
        expect(captured()).not.toHaveBeenCalled();
        expect(live()).toHaveLength(0);
    });

    it("never starts when a bar does not draw in time", async () => {
        const support = await asking();
        vi.useFakeTimers();
        try {
            fake.barsSlow = true;
            say(help(), SUPPORT_IPC.allow);
            await vi.advanceTimersByTimeAsync(5_000);
            expect(support.supportActive()).toBe(false);
            expect(captured()).not.toHaveBeenCalled();
        } finally {
            vi.useRealTimers();
        }
    });
});
