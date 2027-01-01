/**
 * The Electron half of Polar's use of this computer: the switch and the list of
 * apps (kept here, changed only in this computer's own window), the consent
 * prompt, the indicator with Stop, the stop keys, the drawing layer, and the
 * floating Polar bar opened with a shortcut.
 *
 * Nothing here is reachable by the server's page except opening the settings
 * window and the bar: neither turns anything on by itself.
 */

import { z } from "zod";
import { join } from "node:path";
import { eyeScript } from "./eye-source";
import { CHANNELS } from "@/shared/bridge";
import { readdir } from "node:fs/promises";
import { createInterface } from "node:readline";
import * as view from "@/shared/computer-screen";
import * as access from "@/shared/computer-access";
import { openPolarisWindow } from "@/main/windows";
import { holdGlobalKey } from "@/main/call-hotkeys";
import { spawnPowerShell } from "@/main/window-track";
import { app, BrowserWindow, powerSaveBlocker, screen, shell } from "electron";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { startInputDriver, STOP_KEYS } from "@/main/remote-control";
import { indicatorHtml, type PixelRect } from "@/shared/remote-control";
import { ComputerEngine, type ComputerGlance, type Eye, type Hands, type StartApp } from "./engine";

/** Where control works today: the helpers are Windows'. */
export const SUPPORTED = process.platform === "win32";

/** The shortcuts offered for the bar; the first is the default. */
export const BAR_SHORTCUTS = process.platform === "darwin"
    ? ["Control+Space", "Control+Alt+Space", "CommandOrControl+Shift+Space"]
    : ["Control+Alt+Space", "Control+Shift+Space", "Alt+Shift+Space"];

const storeSchema = z.object({
    enabled: z.boolean().catch(false),
    apps: z.record(z.string(), z.object({ name: z.string().max(200), answer: z.enum(["always", "deny"]) })).catch({}),
    /** "" turns the shortcut off. */
    shortcut: z.string().max(60).catch(BAR_SHORTCUTS[0]!)
});
type Store = z.infer<typeof storeSchema>;

const EMPTY: Store = { enabled: false, apps: {}, shortcut: BAR_SHORTCUTS[0]! };
let cached: Store | null = null;

const storeFile = () => join(app.getPath("userData"), "computer-control.json");

function store(): Store {
    if (cached) return cached;
    try {
        cached = storeSchema.parse(JSON.parse(readFileSync(storeFile(), "utf8")));
    } catch {
        cached = EMPTY;
    }
    return cached;
}

function save(next: Store): void {
    cached = next;
    try {
        writeFileSync(`${storeFile()}.tmp`, JSON.stringify(next), { mode: 0o600 });
        renameSync(`${storeFile()}.tmp`, storeFile());
    } catch (error) {
        console.warn("computer: could not keep the settings", error);
    }
}

const SPANISH = {
    askTitle: "Polar quiere usar {app}",
    askBody: "Podrá ver su ventana, hacer clic y escribir en ella.",
    warn: "Con esta app se puede hacer cualquier cosa en el equipo.",
    once: "Permitir una vez", always: "Permitir siempre", deny: "No permitir",
    title: "Polar usa este equipo",
    on: "Polar puede ver y usar las apps que permitas. Te pregunta antes de cada una.",
    off: "Desactivado. Polar no puede ver la pantalla ni tocar nada.",
    unsupported: "Todavía no está disponible en este sistema.",
    enable: "Activar", disable: "Desactivar", close: "Cerrar", remove: "Quitar", allowed: "Permitida siempre", refused: "Nunca",
    shortcut: "Atajo para abrir Polar", use: "Usar", current: "En uso", taken: "Otro programa lo usa", none: "Sin atajo",
    using: "Polar está usando {app}", stop: "Detener", keys: "{keys} o Esc dos veces"
};
const ENGLISH: typeof SPANISH = {
    askTitle: "Polar wants to use {app}",
    askBody: "It will see its window, and click and type in it.",
    warn: "This app can do anything on the computer.",
    once: "Allow once", always: "Always allow", deny: "Don't allow",
    title: "Polar uses this computer",
    on: "Polar can see and use the apps you allow. It asks before each one.",
    off: "Off. Polar cannot see the screen or touch anything.",
    unsupported: "Not available on this system yet.",
    enable: "Turn on", disable: "Turn off", close: "Close", remove: "Remove", allowed: "Always allowed", refused: "Never",
    shortcut: "Shortcut that opens Polar", use: "Use", current: "In use", taken: "Another program uses it", none: "No shortcut",
    using: "Polar is using {app}", stop: "Stop", keys: "{keys} or Esc twice"
};
const words = () => (app.getLocale().toLowerCase().startsWith("es") ? SPANISH : ENGLISH);

/** A local window whose buttons are links it catches. */
function panelWindow(html: string, size: { width: number; height: number; }, press: (action: string, window: BrowserWindow) => void, existing?: BrowserWindow | null): BrowserWindow {
    const window = existing && !existing.isDestroyed()
        ? existing
        : new BrowserWindow({
            ...size,
            show: false,
            resizable: true,
            minimizable: false,
            maximizable: false,
            autoHideMenuBar: true,
            title: "Polaris",
            alwaysOnTop: true,
            webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false }
        });
    if (window !== existing) {
        window.removeMenu();
        window.on("page-title-updated", (event) => event.preventDefault());
        window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
        window.webContents.on("will-navigate", (event, url) => {
            event.preventDefault();
            if (url.startsWith(view.PANEL_SCHEME)) press(url.slice(view.PANEL_SCHEME.length), window);
        });
        window.once("ready-to-show", () => window.show());
    }
    void window.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
    return window;
}

const CONSENT_TIMEOUT_MS = 90_000;

function askPerson(name: string, canAlways: boolean): Promise<access.AppChoice | null> {
    const t = words();
    const buttons = [
        { action: "deny", label: t.deny },
        ...(canAlways ? [{ action: "always", label: t.always }] : []),
        { action: "once", label: t.once, primary: true }
    ];
    return new Promise((resolve) => {
        let answered = false;
        const done = (choice: access.AppChoice | null, window: BrowserWindow) => {
            if (answered) return;
            answered = true;
            clearTimeout(timer);
            if (!window.isDestroyed()) window.destroy();
            resolve(choice);
        };
        const window = panelWindow(view.panelHtml(t.askTitle.replace("{app}", name), canAlways ? t.askBody : `${t.askBody} ${t.warn}`, [], buttons), { width: 440, height: 200 }, (action, from) => {
            if (action === "once" || action === "always" || action === "deny") done(action, from);
        });
        const timer = setTimeout(() => done(null, window), CONSENT_TIMEOUT_MS);
        window.on("closed", () => done(null, window));
    });
}

// --- The helper that looks -----------------------------------------------

const REQUEST_TIMEOUT_MS = 20_000;

/** The looking helper, started on first use and kept warm. */
function eyeClient(onEscape: () => void): Eye & { close(): void; } {
    let child: ReturnType<typeof spawnPowerShell> | null = null;
    let next = 0;
    const waiting = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: NodeJS.Timeout; }>();
    const fail = () => {
        child?.kill();
        child = null;
        for (const entry of waiting.values()) {
            clearTimeout(entry.timer);
            entry.reject(new Error("the screen helper stopped"));
        }
        waiting.clear();
    };
    const start = () => {
        if (child) return child;
        const started = spawnPowerShell(eyeScript());
        child = started;
        createInterface({ input: started.stdout }).on("line", (line) => {
            let message: { id?: number; value?: unknown; error?: boolean; event?: string; };
            try {
                message = JSON.parse(line) as typeof message;
            } catch {
                return;
            }
            if (message.event === "esc") onEscape();
            const entry = message.id === undefined ? undefined : waiting.get(message.id);
            if (!entry) return;
            waiting.delete(message.id!);
            clearTimeout(entry.timer);
            if (message.error) entry.reject(new Error("the screen helper could not answer"));
            else entry.resolve(message.value);
        });
        started.stderr.on("data", () => undefined);
        started.stdin.on("error", () => undefined);
        const gone = () => {
            if (child === started) fail();
        };
        started.once("exit", gone);
        started.once("error", gone);
        return started;
    };
    const request = (command: string, ...args: (string | number)[]) =>
        new Promise<unknown>((resolve, reject) => {
            const id = ++next;
            const helper = start();
            const timer = setTimeout(fail, REQUEST_TIMEOUT_MS);
            waiting.set(id, { resolve, reject, timer });
            helper.stdin.write(`${[command, id, ...args].join("\t")}\n`);
        });
    const rects = (list: readonly PixelRect[]) => list.map((r) => [r.x, r.y, r.width, r.height].map(Math.round).join(",")).join(";") || "-";
    return {
        windows: async () => view.parseWindows(await request("windows")),
        tree: async (handle) => view.parseElements(await request("tree", handle)),
        capture: async (area, maxWidth, parts, masks) => {
            const raw = await request("capture", area.x, area.y, area.width, area.height, maxWidth, rects(parts), rects(masks));
            const shot = z.object({ data: z.string(), width: z.number().int(), height: z.number().int() }).safeParse(raw);
            return shot.success ? shot.data : null;
        },
        state: async () => view.parseState(await request("state")),
        focus: async (handle) => void (await request("focus", handle)),
        page: async (handle) => {
            const urls = z.array(z.string()).safeParse(await request("page", handle));
            return urls.success ? urls.data : [];
        },
        close: () => {
            child?.stdin.end();
            fail();
        }
    };
}

// --- The parts the engine drives -------------------------------------------

let eye: ReturnType<typeof eyeClient> | null = null;
let indicator: { window: BrowserWindow; app: string; } | null = null;
let overlay: { window: BrowserWindow; timer: NodeJS.Timeout; } | null = null;
let releaseBarKey: (() => void) | null = null;
let settingsWindow: BrowserWindow | null = null;
let bar: BrowserWindow | null = null;
let presses: number[] = [];
let typedEscapeAt = 0;
let serverOf: () => string | null = () => null;
let addressesOf: () => readonly string[] = () => [];
let changed: () => void = () => undefined;

function escaped(): void {
    const now = Date.now();
    // Polar's own Esc is not the person's.
    if (now - typedEscapeAt < 300) return;
    const result = view.escTwice(presses, now);
    presses = result.presses;
    if (result.stop) engine.stop();
}

function hands(): Hands | null {
    const driver = startInputDriver(() => engine.stop());
    if (!driver) return null;
    const at = (x: number, y: number): PixelRect => ({ x, y, width: 1, height: 1 });
    let last = at(0, 0);
    return {
        move(x, y) {
            last = at(x, y);
            driver.apply([{ t: "move", x: 0, y: 0 }], last);
        },
        apply(events) {
            if (events.some((event) => event.t === "key" && event.code === "Escape")) typedEscapeAt = Date.now();
            driver.apply(events, last);
        },
        type: (text) => driver.text(text),
        release: () => driver.release(last),
        close: () => driver.close(last)
    };
}

let awake: number | null = null;

/** The computer does not sleep while a task holds it. */
function keepAwake(working: boolean): void {
    if (working && awake === null) awake = powerSaveBlocker.start("prevent-app-suspension");
    else if (!working && awake !== null) {
        powerSaveBlocker.stop(awake);
        awake = null;
    }
}

function showIndicator(appName: string | null): void {
    keepAwake(appName !== null);
    if (indicator && (appName === null || indicator.app !== appName)) {
        if (!indicator.window.isDestroyed()) indicator.window.destroy();
        indicator = null;
    }
    if (appName === null || indicator) return;
    const t = words();
    const area = screen.getPrimaryDisplay().workArea;
    const width = Math.min(560, area.width - 40);
    const window = new BrowserWindow({
        width, height: 40, x: Math.round(area.x + (area.width - width) / 2), y: area.y + 8,
        frame: false, resizable: false, minimizable: false, maximizable: false, skipTaskbar: true, focusable: false, alwaysOnTop: true, show: false,
        webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false }
    });
    window.setAlwaysOnTop(true, "screen-saver");
    window.setContentProtection(true);
    window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    window.webContents.on("will-navigate", (event, url) => {
        event.preventDefault();
        if (url === "polaris-control:stop") engine.stop();
    });
    const html = indicatorHtml({ title: t.using.replace("{app}", appName), stop: t.stop, hotkey: t.keys }, STOP_KEYS);
    void window.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
    window.once("ready-to-show", () => window.showInactive());
    indicator = { window, app: appName };
}

const DRAWING_MS = 12_000;

function clearDrawing(): void {
    if (!overlay) return;
    clearTimeout(overlay.timer);
    if (!overlay.window.isDestroyed()) overlay.window.destroy();
    overlay = null;
}

/** The click-through drawing over every screen, cleared on its own. */
function draw(marks: readonly view.DrawnMark[], area: PixelRect): void {
    clearDrawing();
    if (marks.length === 0) return;
    const bounds = screen.screenToDipRect(null, area);
    const window = new BrowserWindow({
        ...bounds, frame: false, transparent: true, backgroundColor: "#00000000", hasShadow: false, resizable: false, movable: false,
        focusable: false, skipTaskbar: true, alwaysOnTop: true, show: false, enableLargerThanScreen: true,
        webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false }
    });
    window.setIgnoreMouseEvents(true);
    window.setContentProtection(true);
    window.setAlwaysOnTop(true, "screen-saver");
    window.webContents.on("will-navigate", (event) => event.preventDefault());
    // The marks are physical pixels; the page is drawn in scaled ones.
    const zoom = bounds.width / Math.max(1, area.width);
    const html = view.marksHtml(marks).replace("<svg>", `<svg viewBox="0 0 ${area.width} ${area.height}" preserveAspectRatio="none" data-zoom="${zoom.toFixed(3)}">`);
    void window.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
    window.once("ready-to-show", () => window.showInactive());
    overlay = { window, timer: setTimeout(clearDrawing, DRAWING_MS) };
}

/** The Start menu's shortcuts, with the program each one starts. */
async function startApps(): Promise<StartApp[]> {
    const roots = [process.env["ProgramData"], app.getPath("appData")]
        .filter((root): root is string => Boolean(root))
        .map((root) => join(root, "Microsoft", "Windows", "Start Menu", "Programs"));
    const found: StartApp[] = [];
    for (const root of roots) {
        const entries = await readdir(root, { recursive: true }).catch(() => [] as string[]);
        for (const entry of entries) {
            if (!entry.toLowerCase().endsWith(".lnk")) continue;
            const shortcut = join(root, entry);
            try {
                const path = shell.readShortcutLink(shortcut).target;
                if (!path.toLowerCase().endsWith(".exe")) continue;
                found.push({ name: shortcut.slice(shortcut.lastIndexOf("\\") + 1, -4), path, shortcut });
            } catch {
                // A shortcut Windows cannot read is not offered.
            }
        }
    }
    return found;
}

export const engine = new ComputerEngine({
    platform: process.platform as access.Platform,
    own: [process.execPath],
    selfAddresses: () => [serverOf() ?? "", ...addressesOf()],
    enabled: () => SUPPORTED && store().enabled,
    eye: () => (eye ??= eyeClient(escaped)),
    hands,
    kept: () => new Map(Object.entries(store().apps).map(([key, entry]) => [key, entry.answer])),
    keep: (key, answer, name) => save({ ...store(), apps: { ...store().apps, [key]: { name: name.slice(0, 200), answer } } }),
    grants: () => Object.entries(store().apps).map(([key, entry]) => ({ key, name: entry.name, answer: entry.answer })),
    forget: (key) => {
        const { [key]: _gone, ...apps } = store().apps;
        save({ ...store(), apps });
    },
    ask: askPerson,
    startApps,
    launch: async (found) => void (await shell.openPath(found.shortcut)),
    draw,
    indicator: showIndicator,
    now: Date.now,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms))
});

/** Whether this computer takes steps now, for the capabilities it announces. */
export function computerControlOn(): boolean {
    return SUPPORTED && store().enabled;
}

// --- The bar and the settings window ---------------------------------------

const BAR = { width: 440, height: 640 };

/** The floating Polar over every window: the chat itself, in a small window
 *  that stays on top and is left out of screenshots. Pressed again, it hides. */
export function toggleBar(): void {
    const server = serverOf();
    if (!server) return;
    if (bar && !bar.isDestroyed()) {
        if (bar.isVisible() && bar.isFocused()) bar.hide();
        else {
            bar.show();
            bar.focus();
        }
        return;
    }
    const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
    bar = openPolarisWindow(new URL("/polar/bar", server).toString(), serverOf, {
        title: "Polar",
        width: BAR.width,
        height: Math.min(BAR.height, area.height - 32),
        x: area.x + area.width - BAR.width - 16,
        y: area.y + area.height - Math.min(BAR.height, area.height - 32) - 16
    });
    bar.setAlwaysOnTop(true, "floating");
    bar.setContentProtection(true);
    bar.once("closed", () => (bar = null));
}

/** Sends the window in front to the floating Polar's message box. */
export const WINDOW_SHORTCUT = "CommandOrControl+Alt+Period";
let takenWindow: { image: string | null; text: string; app: string; } | null = null;

async function sendWindow(): Promise<void> {
    const seen = await engine.glance(true, true).catch(() => null);
    if (!seen?.text || !seen.app) return;
    takenWindow = { image: seen.image, text: seen.text, app: seen.app };
    if (!bar || bar.isDestroyed()) toggleBar();
    else {
        bar.show();
        bar.focus();
        bar.webContents.send(CHANNELS.computerWindowReady);
    }
}

/** The window sent with the shortcut, handed to the floating Polar once. */
export function takeWindow(sender: Electron.WebContents): typeof takenWindow {
    if (!bar || bar.isDestroyed() || bar.webContents !== sender) return null;
    const taken = takenWindow;
    takenWindow = null;
    return taken;
}

function holdShortcut(): boolean {
    releaseBarKey?.();
    releaseBarKey = null;
    const { shortcut } = store();
    if (!shortcut) return true;
    releaseBarKey = holdGlobalKey(shortcut, toggleBar);
    return releaseBarKey !== null;
}

function settingsHtml(note = ""): string {
    const t = words();
    const current = store();
    const rows: view.PanelRow[] = [
        ...Object.entries(current.apps).map(([key, entry]) => ({
            label: entry.name,
            detail: entry.answer === "always" ? t.allowed : t.refused,
            buttons: [{ action: `remove:${encodeURIComponent(key)}`, label: t.remove }]
        })),
        ...BAR_SHORTCUTS.map((shortcut) => ({
            label: shortcut,
            detail: current.shortcut === shortcut ? (releaseBarKey ? t.current : t.taken) : t.shortcut,
            buttons: current.shortcut === shortcut ? [{ action: "shortcut:", label: t.none }] : [{ action: `shortcut:${shortcut}`, label: t.use }]
        }))
    ];
    const body = !SUPPORTED ? t.unsupported : current.enabled ? t.on : t.off;
    return view.panelHtml(t.title, note || body, rows, [
        { action: "close", label: t.close },
        ...(SUPPORTED ? [current.enabled ? { action: "disable", label: t.disable } : { action: "enable", label: t.enable, primary: true }] : [])
    ]);
}

function pressSettings(action: string, window: BrowserWindow): void {
    const current = store();
    if (action === "close") return window.close();
    if (action === "enable" || action === "disable") {
        save({ ...current, enabled: action === "enable" });
        if (action === "disable") engine.stop();
        changed();
    } else if (action.startsWith("remove:")) {
        const { [decodeURIComponent(action.slice(7))]: _gone, ...apps } = current.apps;
        save({ ...current, apps });
    } else if (action.startsWith("shortcut:")) {
        const shortcut = action.slice(9);
        if (shortcut === "" || BAR_SHORTCUTS.includes(shortcut)) {
            save({ ...current, shortcut });
            holdShortcut();
        }
    } else return;
    panelWindow(settingsHtml(), { width: 520, height: 520 }, pressSettings, window);
}

export function openComputerSettings(): void {
    if (settingsWindow && !settingsWindow.isDestroyed()) {
        settingsWindow.focus();
        return;
    }
    settingsWindow = panelWindow(settingsHtml(), { width: 520, height: 520 }, pressSettings);
}

const BAR_COMPACT = 150;

/** The floating Polar grown or shrunk from its bottom edge, asked by its own page alone. */
export function sizeBar(sender: Electron.WebContents, expanded: boolean): void {
    if (!bar || bar.isDestroyed() || bar.webContents !== sender) return;
    const now = bar.getBounds();
    const area = screen.getDisplayMatching(now).workArea;
    const height = expanded ? Math.min(BAR.height, area.height - 32) : BAR_COMPACT;
    bar.setMinimumSize(360, BAR_COMPACT);
    const y = Math.max(area.y, Math.min(now.y + now.height - height, area.y + area.height - height));
    bar.setBounds({ x: now.x, y, width: now.width, height });
}

/** The screen for the live conversation, given to the floating Polar alone. */
export function glanceFor(sender: Electron.WebContents, image: boolean): Promise<ComputerGlance> | null {
    if (!bar || bar.isDestroyed() || bar.webContents !== sender) return null;
    return engine.glance(image);
}

/** Called once the app is ready. `onChange` re-announces this computer. */
export function startComputerControl(server: () => string | null, onChange: () => void, addresses: () => readonly string[]): void {
    serverOf = server;
    addressesOf = addresses;
    changed = onChange;
    holdShortcut();
    if (SUPPORTED) holdGlobalKey(WINDOW_SHORTCUT, () => void sendWindow());
    app.on("will-quit", () => {
        engine.stop();
        clearDrawing();
        eye?.close();
    });
}
