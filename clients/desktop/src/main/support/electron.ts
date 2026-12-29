/**
 * Get help, in the app: its window, the indicator on every display, the hidden
 * streaming page, and everything that ends a session on its own. The rules are
 * in `session.ts`; nothing here starts until somebody opens Get help, and only
 * the small window exists until a session does.
 */

import { join } from "node:path";
import { hostname, release } from "node:os";
import {
    app,
    BrowserWindow,
    desktopCapturer,
    ipcMain,
    powerMonitor,
    screen,
    session as sessions,
    shell,
    systemPreferences,
    type IpcMainEvent,
    type IpcMainInvokeEvent,
    type Session,
    type Streams
} from "electron";
import { createGuestSupportApi, createSupportApi } from "./api";
import { SupportSession, type SupportIndicator, type SupportInput, type SupportStream } from "./session";
import { UnattendedAgent } from "./unattended";
import { keepAccess, loadAccess } from "./unattended-store";
import { startInputDriver, type InputDriver } from "../remote-control";
import { parseControlBatch, type PixelRect } from "@/shared/remote-control";
import { textSize } from "../settings";
import { textScale } from "@/shared/text-size";
import { kindOf, openSupportBar, openSupportStream, openSupportWindow } from "../windows";
import { SUPPORT_IPC } from "@/shared/support-ipc";
import type { StreamCommand, StreamEvent, SupportDisplay } from "@/shared/support";

export interface SupportHost {
    /** The Polaris in use, or null. */
    readonly server: () => string | null;
    /** The capture page's own session gets the trust and headers the window's has. */
    readonly prepare: (partition: Session) => void;
    /** A session began or ended, for the tray. */
    readonly running: (stop: (() => void) | null) => void;
    /** Open a page of the Polaris in use, in the main window. */
    readonly show: (path: string) => void;
    /** The other addresses the Polaris in use answers on. */
    readonly addresses: () => readonly string[];
    /** Start with the computer, so it can be reached after a restart and a sign-in. */
    readonly openAtLogin: () => void;
}

const PARTITION = "polaris-support";
/** What a guest asks from: no cookies, in memory only. */
const GUEST_PARTITION = "polaris-support-guest";
const WATCH_MS = 2_000;
/** A bar that has not drawn by now is not going to. */
const BAR_MS = 5_000;
/** At the default text size; it grows with the account's. */
const BAR = { width: 380, height: 44 };

let host: SupportHost | null = null;
let help: SupportSession | null = null;
let unattended: UnattendedAgent | null = null;
/** The running session nobody here allowed, which turning access off ends. */
let attended: string | null = null;
let helpWindow: BrowserWindow | null = null;
let stream: { window: BrowserWindow; heard: (event: StreamEvent) => void; } | null = null;
/** The indicator, by the display it is on. */
let bars = new Map<number, BrowserWindow>();
let barLost: (() => void) | null = null;
/** Whether each bar got on screen: what it is still waiting for, and the ones that did. */
const drawing = new WeakMap<BrowserWindow, Promise<boolean>>();
const drawn = new WeakSet<BrowserWindow>();
let displayId = "";
let watch: ReturnType<typeof setInterval> | null = null;
let prepared = false;
let wasRunning = false;

/** Whether a session holds anything: an update must not restart the app under it. */
export function supportActive(): boolean {
    return help?.active ?? false;
}

export function stopSupport(): void {
    help?.stop("stopped");
}

function send(window: BrowserWindow | null | undefined, channel: string, payload: unknown): void {
    if (window && !window.isDestroyed()) window.webContents.send(channel, payload);
}

function changed(): void {
    if (!help) return;
    const view = help.view();
    send(helpWindow, SUPPORT_IPC.changed, view);
    floatPrompt();
    for (const bar of bars.values()) send(bar, SUPPORT_IPC.changed, view);
    if (help.active === wasRunning) return;
    wasRunning = help.active;
    host?.running(help.active ? stopSupport : null);
    if (help.active) startWatching();
    else stopWatching();
}

/** The window stays above everything only while it asks. */
function floatPrompt(): void {
    if (helpWindow && !helpWindow.isDestroyed()) helpWindow.setAlwaysOnTop(help?.view().phase === "asking");
}

// --- What ends a session without being asked ---------------------------------

function ended(message: string): void {
    help?.stop("stopped", message);
}

const onLock = () => ended("The session ended because this computer was locked.");
const onSleep = () => ended("The session ended because this computer went to sleep.");
const onDisplays = () => {
    if (!help?.mayCapture) return;
    const unplugged = !screen.getAllDisplays().some((each) => String(each.id) === displayId);
    void everyBar().then((shown) => {
        if (!help?.mayCapture) return;
        if (!shown) return ended("Polaris could not keep the sharing indicator on screen, so the session ended.");
        command({ type: "displays", displays: displays() });
        if (unplugged) capturePrimary();
    });
};

/** The display being sent is gone: carry on with the main one. */
function capturePrimary(): void {
    displayId = String(screen.getPrimaryDisplay().id);
    void capture().catch(() => stream?.heard({ type: "capture-failed" }));
}

/** Signing out of the dashboard takes the session with it, at once. */
const onCookie = (_event: unknown, cookie: Electron.Cookie, cause: string, removed: boolean) => {
    if (!removed || cause === "overwrite" || !cookie.name.endsWith("polaris.session_token")) return;
    const origin = help?.origin;
    // A guest session is nobody's sign-in to lose.
    if (origin && origin === host?.server() && new URL(origin).hostname.endsWith((cookie.domain ?? "").replace(/^\./, ""))) ended("The session ended because you signed out.");
};

function startWatching(): void {
    powerMonitor.on("lock-screen", onLock);
    powerMonitor.on("suspend", onSleep);
    screen.on("display-added", onDisplays);
    screen.on("display-removed", onDisplays);
    screen.on("display-metrics-changed", onDisplays);
    sessions.defaultSession.cookies.on("changed", onCookie);
    watch = setInterval(() => {
        // Linux sends no lock event, so the lock is asked for too.
        if (powerMonitor.getSystemIdleState(3600) === "locked") onLock();
        else if (help?.movedAway) ended("The session ended because this app moved to another Polaris.");
    }, WATCH_MS);
}

function stopWatching(): void {
    powerMonitor.off("lock-screen", onLock);
    powerMonitor.off("suspend", onSleep);
    screen.off("display-added", onDisplays);
    screen.off("display-removed", onDisplays);
    screen.off("display-metrics-changed", onDisplays);
    sessions.defaultSession.cookies.off("changed", onCookie);
    if (watch) clearInterval(watch);
    watch = null;
}

// --- The indicator ------------------------------------------------------------

function closeBars(): void {
    const closing = bars;
    bars = new Map();
    for (const bar of closing.values()) if (!bar.isDestroyed()) bar.destroy();
}

function barBounds({ workArea }: Electron.Display): Electron.Rectangle {
    const scale = textScale(textSize());
    const width = Math.min(Math.round(BAR.width * scale), workArea.width);
    return { x: workArea.x + Math.round((workArea.width - width) / 2), y: workArea.y + 8, width, height: Math.round(BAR.height * scale) };
}

/** Keep one bar on every display: those that stay are moved, never taken down, and new ones are opened. */
function fitBars(): Promise<boolean> {
    try {
        const shown = screen.getAllDisplays();
        for (const [id, bar] of bars) {
            if (shown.some((display) => display.id === id)) continue;
            bars.delete(id);
            if (!bar.isDestroyed()) bar.destroy();
        }
        for (const display of shown) {
            const bar = bars.get(display.id);
            if (bar) bar.setBounds(barBounds(display));
            else openBar(display);
        }
        // Bars an earlier call opened may still be loading. One taken down since, for an unplugged display, does not count.
        const waiting = [...bars].map(async ([id, bar]) => (await drawing.get(bar)) === true || bars.get(id) !== bar);
        return Promise.all(waiting).then((results) => bars.size > 0 && results.every(Boolean));
    } catch {
        closeBars();
        return Promise.resolve(false);
    }
}

/** Resolves true only once every display there is by then has its bar on screen. */
async function everyBar(): Promise<boolean> {
    do {
        if (!(await fitBars())) return false;
    } while (!screen.getAllDisplays().every((display) => {
        const bar = bars.get(display.id);
        return bar !== undefined && drawn.has(bar);
    }));
    return true;
}

/** The account's text size changed: the bars take the room it needs. */
export function followSupportTextSize(): void {
    if (help?.mayCapture) onDisplays();
}

/** One bar on one display; `drawing` resolves once it is visible. */
function openBar(display: Electron.Display): void {
    const bar = openSupportBar(barBounds(display));
    bars.set(display.id, bar);
    drawing.set(bar, new Promise((resolve) => {
        const gone = () => {
            resolve(false);
            if (bars.get(display.id) !== bar) return;
            closeBars();
            barLost?.();
        };
        const late = setTimeout(gone, BAR_MS);
        bar.once("ready-to-show", () => {
            clearTimeout(late);
            // `openSupportBar` listens first and shows the window.
            if (!bar.isVisible()) return gone();
            drawn.add(bar);
            resolve(true);
        });
        bar.on("closed", () => {
            clearTimeout(late);
            gone();
        });
        bar.webContents.on("render-process-gone", gone);
        bar.webContents.on("did-fail-load", gone);
    }));
}

const indicator: SupportIndicator = {
    show(_helper, lost) {
        barLost = lost;
        closeBars();
        return everyBar();
    },
    pause() {
        // The bars follow the view (`changed`).
    },
    hide() {
        barLost = null;
        closeBars();
    }
};

// --- Typing for the helper ------------------------------------------------------

let driver: InputDriver | null = null;

/** The shared screen's rectangle in physical pixels, the only place input can land. */
function sharedRect(): PixelRect | null {
    const display = screen.getAllDisplays().find((each) => String(each.id) === displayId);
    if (!display) return null;
    return process.platform === "win32" ? screen.dipToScreenRect(null, display.bounds) : display.bounds;
}

const input: SupportInput = {
    // SendInput is Windows's; elsewhere the helper can only look.
    available: process.platform === "win32",
    start(lost) {
        this.stop();
        driver = startInputDriver(lost);
        return driver !== null;
    },
    apply(raw) {
        const events = parseControlBatch(raw);
        const area = sharedRect();
        if (events && area) driver?.apply(events, area);
    },
    release() {
        if (!driver) return;
        const area = sharedRect();
        if (area) driver?.release(area);
    },
    stop() {
        driver?.close(sharedRect() ?? { x: 0, y: 0, width: 1, height: 1 });
        driver = null;
    }
};

// --- The screen ----------------------------------------------------------------

function displays(): SupportDisplay[] {
    const primary = screen.getPrimaryDisplay().id;
    return screen.getAllDisplays().map((display, index) => ({
        id: String(display.id),
        name: (display.label || `Display ${index + 1}`).slice(0, 120),
        width: Math.max(1, Math.round(display.size.width * display.scaleFactor)),
        height: Math.max(1, Math.round(display.size.height * display.scaleFactor)),
        primary: display.id === primary
    }));
}

/** The only way the capture page gets a screen: it asked, it is the live one, and Allow was pressed. */
function capturePartition(): Session {
    const partition = sessions.fromPartition(PARTITION);
    if (prepared) return partition;
    prepared = true;
    host?.prepare(partition);
    const ours = (contents: Electron.WebContents | null) => Boolean(contents && stream && contents === stream.window.webContents);
    partition.setPermissionRequestHandler((contents, permission, callback) => callback(permission === "display-capture" && ours(contents) && Boolean(help?.mayCapture)));
    partition.setPermissionCheckHandler((contents, permission) => permission === "media" && ours(contents) && Boolean(help?.mayCapture));
    partition.setDisplayMediaRequestHandler((request, callback) => {
        const refuse = () => (callback as (streams: Streams | null) => void)(null);
        if (!stream || request.frame !== stream.window.webContents.mainFrame || !help?.mayCapture) return refuse();
        desktopCapturer
            .getSources({ types: ["screen"], thumbnailSize: { width: 0, height: 0 } })
            .then((sources) => {
                // Stopped while the system was listing the screens.
                const source = sources.find((each) => each.display_id === displayId) ?? sources[0];
                if (!source || !help?.mayCapture) return refuse();
                callback({ video: { id: source.id, name: source.name } });
            })
            .catch(refuse);
    });
    return partition;
}

function command(payload: StreamCommand): void {
    send(stream?.window, SUPPORT_IPC.command, payload);
}

/** Every start and switch of the capture goes through here, so none of them outruns a bar. */
async function capture(): Promise<void> {
    if (!(await everyBar()) || !help?.mayCapture) throw new Error("No sharing indicator");
    const window = stream?.window;
    if (!window || window.isDestroyed()) throw new Error("No capture page");
    // As a user gesture: the screen is only handed to a page somebody acted on.
    return window.webContents.executeJavaScript(`window.startCapture(${JSON.stringify(displayId)})`, true) as Promise<void>;
}

function createStream(heard: (event: StreamEvent) => void): SupportStream {
    let own: BrowserWindow | null = null;
    return {
        async start(config) {
            displayId = String(screen.getPrimaryDisplay().id);
            const window = openSupportStream(capturePartition());
            own = window;
            stream = { window, heard };
            const lost = () => {
                if (stream?.window === window) heard({ type: "closed", reason: "lost" });
            };
            window.webContents.on("render-process-gone", lost);
            await window.loadFile(join(__dirname, "..", "renderer", "support-stream.html"));
            send(window, SUPPORT_IPC.command, { type: "start", config } satisfies StreamCommand);
        },
        consent(decision, mode) {
            if (decision === "allow") command({ type: "displays", displays: displays() });
            command({ type: "consent", decision, ...(mode ? { mode } : {}) });
        },
        capture,
        pause: (paused) => command({ type: "pause", paused }),
        stop(reason) {
            const window = own;
            own = null;
            if (!window || window.isDestroyed()) return;
            if (stream?.window === window) stream = null;
            send(window, SUPPORT_IPC.command, { type: "stop", reason } satisfies StreamCommand);
            // Long enough for the goodbye to leave; capture stopped on the command itself.
            setTimeout(() => {
                if (!window.isDestroyed()) window.destroy();
            }, 500);
        }
    };
}

// --- The window and its channels ------------------------------------------------

function screenBlocked(): boolean {
    return process.platform === "darwin" && systemPreferences.getMediaAccessStatus("screen") !== "granted";
}

function createSession(): SupportSession {
    return new SupportSession({
        api: (origin, guest) => {
            if (!guest) return createSupportApi(origin, (url, init) => sessions.defaultSession.fetch(url, init));
            const partition = sessions.fromPartition(GUEST_PARTITION);
            host?.prepare(partition);
            return createGuestSupportApi(origin, (url, init) => partition.fetch(url, init));
        },
        input,
        stream: createStream,
        indicator,
        server: () => host?.server() ?? null,
        addresses: () => host?.addresses() ?? [],
        device: () => ({ name: hostname(), os: `${process.platform} ${release()}`, version: app.getVersion() }),
        screenBlocked,
        changed,
        ask: () => openHelp()
    });
}

function createAgent(): UnattendedAgent {
    return new UnattendedAgent({
        fetch: (url, init) => {
            const partition = sessions.fromPartition(GUEST_PARTITION);
            host?.prepare(partition);
            return partition.fetch(url, init);
        },
        load: loadAccess,
        keep: keepAccess,
        server: () => host?.server() ?? null,
        device: () => ({ name: hostname(), platform: `${process.platform} ${release()}` }),
        locked: () => powerMonitor.getSystemIdleState(3600) === "locked",
        busy: () => help?.active ?? false,
        attend: (call) => {
            help ??= createSession();
            attended = call.sessionId;
            void help.attend({
                ...call,
                done: (proved) => {
                    attended = null;
                    call.done(proved);
                }
            });
        },
        hangUp: () => {
            if (attended) help?.stop("stopped");
        },
        changed: (view) => send(helpWindow, SUPPORT_IPC.unattendedChanged, view),
        unsupported: () =>
            process.platform === "linux" && (process.env.XDG_SESSION_TYPE === "wayland" || process.env.WAYLAND_DISPLAY)
                ? "Wayland asks at the computer every time its screen is shared, so it cannot be left unattended. Sign in with an X11 session to use this."
                : screenBlocked()
                  ? "Let Polaris record the screen first, under Screen Recording in System Settings."
                  : null
    });
}

/** Open Get help, with a code or link to fill in when a deep link brought one. */
export function openHelp(prefill?: string): void {
    if (!host) return;
    help ??= createSession();
    if (prefill && !help.active) {
        help.reset();
        help.prefill(prefill);
    }
    if (helpWindow && !helpWindow.isDestroyed()) {
        if (helpWindow.isMinimized()) helpWindow.restore();
        helpWindow.show();
        helpWindow.focus();
    } else {
        const window = openSupportWindow();
        helpWindow = window;
        window.on("closed", () => {
            if (helpWindow !== window) return;
            helpWindow = null;
            // Closing the window is Cancel or Deny. While sharing, the bar is there to stop it.
            if (help && !help.mayCapture) help.stop("stopped");
            help?.reset();
        });
    }
    floatPrompt();
}

export function startSupport(given: SupportHost): void {
    host = given;
    const from = (event: IpcMainEvent | IpcMainInvokeEvent, ...kinds: string[]) => kinds.includes(kindOf(event.sender) ?? "");
    const agent = (unattended ??= createAgent());
    agent.start();
    ipcMain.handle(SUPPORT_IPC.unattendedState, (event) => (from(event, "support") ? agent.view() : null));
    ipcMain.on(SUPPORT_IPC.unattendedAllow, (event) => {
        if (!from(event, "support")) return;
        void agent.allow().then(() => {
            if (agent.view().phase !== "off") host?.openAtLogin();
        });
    });
    ipcMain.on(SUPPORT_IPC.unattendedApprove, (event) => {
        if (!from(event, "support")) return;
        const path = agent.approvePath();
        if (path) host?.show(path);
    });
    ipcMain.on(SUPPORT_IPC.unattendedOff, (event) => {
        if (from(event, "support")) agent.turnOff();
    });
    ipcMain.handle(SUPPORT_IPC.state, (event) => {
        if (!from(event, "support", "support-bar") || !help) return null;
        return help.view();
    });
    const on = (channel: string, kinds: string[], act: (session: SupportSession, value: unknown) => void) => {
        ipcMain.on(channel, (event, value: unknown) => {
            if (from(event, ...kinds) && help) act(help, value);
        });
    };
    on(SUPPORT_IPC.offer, ["support"], (session) => void session.offer());
    on(SUPPORT_IPC.send, ["support"], (session) => {
        const path = session.sendPath();
        if (path) host?.show(path);
    });
    on(SUPPORT_IPC.enter, ["support"], (session, value) => {
        if (typeof value === "string") void session.enter(value);
    });
    on(SUPPORT_IPC.allow, ["support"], (session, value) => {
        void session.allow(value === "control" ? "control" : "view").then(() => {
            if (session.mayCapture) helpWindow?.minimize();
        });
    });
    on(SUPPORT_IPC.deny, ["support"], (session) => session.deny());
    on(SUPPORT_IPC.pause, ["support", "support-bar"], (session, value) => session.pause(value === true));
    on(SUPPORT_IPC.stop, ["support", "support-bar"], (session) => session.stop("stopped"));
    on(SUPPORT_IPC.screenSettings, ["support"], () => void shell.openExternal("x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture"));
    ipcMain.on(SUPPORT_IPC.event, (event, raw: unknown) => {
        if (!stream || event.sender !== stream.window.webContents) return;
        const heard = raw as StreamEvent;
        // A new screen or a moved one: nothing stays held where it was.
        if (heard?.type === "display") {
            input.release();
            if (!help?.mayCapture || !screen.getAllDisplays().some((each) => String(each.id) === heard.id)) return;
            displayId = heard.id;
            void capture().catch(() => stream?.heard({ type: "capture-failed" }));
            return;
        }
        // A screen that was unplugged ends its track: that is a switch, not a failure.
        if (heard?.type === "capture-failed" && help?.mayCapture && !screen.getAllDisplays().some((each) => String(each.id) === displayId)) return capturePrimary();
        stream.heard(heard);
    });
    // Before the windows close: the indicator cannot be closed by a quit on its own.
    app.on("before-quit", stopSupport);
}
