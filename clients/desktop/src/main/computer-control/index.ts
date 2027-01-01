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
import * as systems from "./support";
import { CHANNELS } from "@/shared/bridge";
import { macSystem } from "./macos";
import type { ComputerSystem } from "./system";
import type { Encode, Frame } from "./pixels";
import { windowsSystem } from "./windows";
import * as view from "@/shared/computer-screen";
import * as access from "@/shared/computer-access";
import { openPolarisWindow } from "@/main/windows";
import { holdGlobalKey } from "@/main/call-hotkeys";
import { hasAccessibilityBus, linuxSystem, waylandSystem } from "./linux";
import { indicatorHtml, type PixelRect } from "@/shared/remote-control";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { ComputerEngine, type ComputerGlance, type Hands } from "./engine";
import { app, BrowserWindow, desktopCapturer, nativeImage, powerSaveBlocker, screen, shell, systemPreferences } from "electron";

const STOP = systems.stopKey(process.platform);
const BAR_SHORTCUTS = systems.barShortcuts(process.platform);
const { WINDOW_SHORTCUTS } = systems;
/** The app's own macOS bundle id (forge.config.js). */
const BUNDLE_ID = "io.github.fjrg2007.polaris";

const storeSchema = z.object({
    enabled: z.boolean().catch(false),
    apps: z.record(z.string(), z.object({ name: z.string().max(200), answer: z.enum(["always", "deny"]) })).catch({}),
    /** "" turns a shortcut off. */
    shortcut: z.string().max(60).catch(BAR_SHORTCUTS[0]!),
    windowShortcut: z.string().max(60).catch(WINDOW_SHORTCUTS[0]!)
});
type Store = z.infer<typeof storeSchema>;

const EMPTY: Store = { enabled: false, apps: {}, shortcut: BAR_SHORTCUTS[0]!, windowShortcut: WINDOW_SHORTCUTS[0]! };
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
    wayland: "Este escritorio (Wayland) no deja que una app sepa qué ventana está en cada sitio, así que Polar no puede usarlo. Elige la sesión Xorg al iniciar sesión para activarlo.",
    noDisplay: "No hay una pantalla que Polar pueda ver desde aquí.",
    noAccessibility: "Este escritorio no describe lo que hay en pantalla, así que Polar no puede usarlo.",
    noHelper: "A esta copia de Polaris le falta una pieza. Actualiza Polaris.",
    unsupported: "Todavía no está disponible en este sistema.",
    permissions: "Polar necesita estos dos permisos de macOS antes de poder usar el equipo.",
    screenPermission: "Grabación de pantalla", accessibilityPermission: "Accesibilidad",
    granted: "Concedido", missing: "Falta", openSettings: "Abrir ajustes", reopen: "Reabrir Polaris",
    forBar: "Abre Polar", forWindow: "Envía la ventana a Polar",
    enable: "Activar", disable: "Desactivar", close: "Cerrar", remove: "Quitar", allowed: "Permitida siempre", refused: "Nunca",
    free: "Libre", use: "Usar", current: "En uso", taken: "Otro programa lo usa", none: "Sin atajo",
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
    wayland: "This desktop (Wayland) does not let an app tell which window is where, so Polar cannot use it. Choose the Xorg session when signing in to turn it on.",
    noDisplay: "There is no screen Polar can see from here.",
    noAccessibility: "This desktop does not describe what is on screen, so Polar cannot use it.",
    noHelper: "This copy of Polaris is missing a part. Update Polaris.",
    unsupported: "Not available on this system yet.",
    permissions: "Polar needs these two macOS permissions before it can use the computer.",
    screenPermission: "Screen Recording", accessibilityPermission: "Accessibility",
    granted: "Allowed", missing: "Missing", openSettings: "Open settings", reopen: "Reopen Polaris",
    forBar: "Opens Polar", forWindow: "Sends the window to Polar",
    enable: "Turn on", disable: "Turn off", close: "Close", remove: "Remove", allowed: "Always allowed", refused: "Never",
    free: "Available", use: "Use", current: "In use", taken: "Another program uses it", none: "No shortcut",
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

// --- This computer's system ------------------------------------------------

const helperPath = () => join(app.isPackaged ? process.resourcesPath : join(app.getAppPath(), "computer-helper", "stage"), "computer-helper", "polaris-computer");

const encode: Encode = (picture, width) => {
    const image = nativeImage.createFromBitmap(picture.data, { width: picture.width, height: picture.height });
    const sized = picture.width === width ? image : image.resize({ width, quality: "good" });
    return { data: sized.toJPEG(60).toString("base64"), ...sized.getSize() };
};

/** macOS: a picture of every display the area touches. */
async function grabDisplays(area: PixelRect): Promise<Frame[]> {
    const touched = screen.getAllDisplays().filter(({ bounds }) =>
        bounds.x < area.x + area.width && area.x < bounds.x + bounds.width && bounds.y < area.y + area.height && area.y < bounds.y + bounds.height);
    const most = (side: "width" | "height") => Math.max(1, ...touched.map((display) => Math.round(display.bounds[side] * display.scaleFactor)));
    const sources = await desktopCapturer.getSources({ types: ["screen"], thumbnailSize: { width: most("width"), height: most("height") } });
    return touched.flatMap((display) => {
        const shot = sources.find((source) => source.display_id === String(display.id))?.thumbnail;
        if (!shot || shot.isEmpty()) return [];
        return [{ rect: display.bounds, ...shot.getSize(), data: shot.toBitmap() }];
    });
}

let system: ComputerSystem | null = null;
/** Linux: whether the desktop describes its windows, asked once the app is ready. */
let describes = false;

function computer(): ComputerSystem {
    if (system) return system;
    const onEscape = () => escaped();
    const onLost = () => engine.stop();
    if (process.platform === "win32") {
        system = windowsSystem({
            onEscape,
            onLost,
            menus: () => [process.env["ProgramData"], app.getPath("appData")].filter((root): root is string => Boolean(root)),
            target: (shortcut) => shell.readShortcutLink(shortcut).target,
            open: async (shortcut) => void (await shell.openPath(shortcut))
        });
    } else if (process.platform === "darwin") {
        system = macSystem({ helper: helperPath(), onEscape, onLost, grab: grabDisplays, encode, open: async (path) => void (await shell.openPath(path)) });
    } else {
        system = systems.isWayland(process.env) ? waylandSystem() : linuxSystem({ onEscape, onLost, encode, own: [process.execPath] });
    }
    return system;
}

/** Whether Polar can use this computer now, and what is missing if not. */
export function support(): systems.Support {
    const mac = process.platform === "darwin";
    return systems.supportOf({
        platform: process.platform,
        env: process.env,
        helper: !mac || existsSync(helperPath()),
        accessibilityBus: describes,
        screenRecording: !mac || systemPreferences.getMediaAccessStatus("screen") === "granted",
        accessibility: !mac || systemPreferences.isTrustedAccessibilityClient(false)
    });
}

// --- The parts the engine drives -------------------------------------------

let indicator: { window: BrowserWindow; app: string; } | null = null;
let overlay: { window: BrowserWindow; timer: NodeJS.Timeout; } | null = null;
let releaseBarKey: (() => void) | null = null;
let releaseWindowKey: (() => void) | null = null;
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

/** The system's mouse and keyboard, held together with the key that stops them. */
function hands(): Hands | null {
    const releaseKey = holdGlobalKey(STOP.accelerator, () => engine.stop());
    if (!releaseKey) return null;
    const inner = computer().hands();
    if (!inner) {
        releaseKey();
        return null;
    }
    return {
        ...inner,
        apply(events) {
            if (events.some((event) => event.t === "key" && event.code === "Escape")) typedEscapeAt = Date.now();
            inner.apply(events);
        },
        close() {
            releaseKey();
            inner.close();
        }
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
    const html = indicatorHtml({ title: t.using.replace("{app}", appName), stop: t.stop, hotkey: t.keys }, STOP.keys);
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

/** Screen pixels as window positions: macOS already counts in them. */
function toDip(area: PixelRect): PixelRect {
    if (process.platform === "win32") return screen.screenToDipRect(null, area);
    if (process.platform !== "linux" || systems.isWayland(process.env)) return area;
    const scale = screen.getPrimaryDisplay().scaleFactor;
    return { ...screen.screenToDipPoint({ x: area.x, y: area.y }), width: Math.round(area.width / scale), height: Math.round(area.height / scale) };
}

/** The click-through drawing over every screen, cleared on its own. */
function draw(marks: readonly view.DrawnMark[], area: PixelRect): void {
    clearDrawing();
    if (marks.length === 0) return;
    const bounds = toDip(area);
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

export const engine = new ComputerEngine({
    platform: process.platform as access.Platform,
    own: process.platform === "darwin" ? [process.execPath, BUNDLE_ID] : [process.execPath],
    selfAddresses: () => [serverOf() ?? "", ...addressesOf()],
    enabled: () => store().enabled && support().kind === "ready",
    eye: () => computer().eye(),
    hands,
    kept: () => new Map(Object.entries(store().apps).map(([key, entry]) => [key, entry.answer])),
    keep: (key, answer, name) => save({ ...store(), apps: { ...store().apps, [key]: { name: name.slice(0, 200), answer } } }),
    grants: () => Object.entries(store().apps).map(([key, entry]) => ({ key, name: entry.name, answer: entry.answer })),
    forget: (key) => {
        const { [key]: _gone, ...apps } = store().apps;
        save({ ...store(), apps });
    },
    ask: askPerson,
    startApps: () => computer().startApps(),
    launch: (found) => computer().launch(found),
    draw,
    indicator: showIndicator,
    now: Date.now,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms))
});

/** Whether this computer takes steps now, for the capabilities it announces. */
export function computerControlOn(): boolean {
    return store().enabled && support().kind === "ready";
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

let takenWindow: { image: string | null; text: string; app: string; } | null = null;

/** Sends the window in front to the floating Polar's message box. */
async function sendWindow(): Promise<void> {
    // macOS gives neither the picture nor the words without its permissions.
    if (support().kind === "permissions") return openComputerSettings();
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

function holdShortcuts(): void {
    releaseBarKey?.();
    releaseWindowKey?.();
    const { shortcut, windowShortcut } = store();
    releaseBarKey = shortcut ? holdGlobalKey(shortcut, toggleBar) : null;
    releaseWindowKey = windowShortcut ? holdGlobalKey(windowShortcut, () => void sendWindow()) : null;
}

const UNSUPPORTED_WORDS = { system: "unsupported", wayland: "wayland", "no-display": "noDisplay", "no-accessibility": "noAccessibility", "no-helper": "noHelper" } as const;

function shortcutRows(kind: "bar" | "window", offered: readonly string[], chosen: string, held: boolean): view.PanelRow[] {
    const t = words();
    const purpose = kind === "bar" ? t.forBar : t.forWindow;
    return offered.map((shortcut) => ({
        label: shortcut,
        detail: `${purpose} - ${chosen === shortcut ? (held ? t.current : t.taken) : t.free}`,
        buttons: chosen === shortcut ? [{ action: `${kind}:`, label: t.none }] : [{ action: `${kind}:${shortcut}`, label: t.use }]
    }));
}

function settingsHtml(note = ""): string {
    const t = words();
    const current = store();
    const state = support();
    const permission = (name: systems.Permission, label: string): view.PanelRow => ({
        label,
        detail: state.kind === "permissions" && state.missing.includes(name) ? t.missing : t.granted,
        buttons: [{ action: `permission:${name}`, label: t.openSettings }]
    });
    const rows: view.PanelRow[] = [
        ...(process.platform === "darwin" && state.kind !== "unsupported"
            ? [permission("screen", t.screenPermission), permission("accessibility", t.accessibilityPermission)]
            : []),
        ...Object.entries(current.apps).map(([key, entry]) => ({
            label: entry.name,
            detail: entry.answer === "always" ? t.allowed : t.refused,
            buttons: [{ action: `remove:${encodeURIComponent(key)}`, label: t.remove }]
        })),
        ...(state.kind === "unsupported" ? [] : shortcutRows("bar", BAR_SHORTCUTS, current.shortcut, releaseBarKey !== null)),
        ...shortcutRows("window", WINDOW_SHORTCUTS, current.windowShortcut, releaseWindowKey !== null)
    ];
    const body = state.kind === "unsupported" ? t[UNSUPPORTED_WORDS[state.reason]]
        : !current.enabled ? t.off
        : state.kind === "permissions" ? t.permissions : t.on;
    return view.panelHtml(t.title, note || body, rows, [
        { action: "close", label: t.close },
        ...(state.kind === "permissions" && state.missing.includes("screen") ? [{ action: "reopen", label: t.reopen }] : []),
        ...(state.kind !== "unsupported" ? [current.enabled ? { action: "disable", label: t.disable } : { action: "enable", label: t.enable, primary: true }] : [])
    ]);
}

const PANES: Readonly<Record<systems.Permission, string>> = {
    screen: "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
    accessibility: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"
};

/** Ask macOS first, so Polaris is in the list the pane shows, then open the pane. */
async function openPermission(name: systems.Permission): Promise<void> {
    if (name === "accessibility") systemPreferences.isTrustedAccessibilityClient(true);
    else await desktopCapturer.getSources({ types: ["screen"], thumbnailSize: { width: 1, height: 1 } }).catch(() => []);
    await shell.openExternal(PANES[name]);
}

const SETTINGS_SIZE = { width: 520, height: 600 };

function showSettings(window: BrowserWindow): void {
    panelWindow(settingsHtml(), SETTINGS_SIZE, pressSettings, window);
}

function pressSettings(action: string, window: BrowserWindow): void {
    const current = store();
    const [verb, value = ""] = [action.slice(0, action.indexOf(":")), action.slice(action.indexOf(":") + 1)];
    if (action === "close") return window.close();
    if (action === "reopen") {
        app.relaunch();
        return app.quit();
    }
    if (action === "enable" || action === "disable") {
        save({ ...current, enabled: action === "enable" });
        if (action === "disable") engine.stop();
        changed();
    } else if (verb === "permission" && (value === "screen" || value === "accessibility")) {
        void openPermission(value);
    } else if (verb === "remove") {
        const { [decodeURIComponent(value)]: _gone, ...apps } = current.apps;
        save({ ...current, apps });
    } else if (verb === "bar" && (value === "" || BAR_SHORTCUTS.includes(value))) {
        save({ ...current, shortcut: value });
        holdShortcuts();
    } else if (verb === "window" && (value === "" || WINDOW_SHORTCUTS.includes(value))) {
        save({ ...current, windowShortcut: value });
        holdShortcuts();
    } else return;
    showSettings(window);
}

export function openComputerSettings(): void {
    if (settingsWindow && !settingsWindow.isDestroyed()) {
        settingsWindow.focus();
        return;
    }
    settingsWindow = panelWindow(settingsHtml(), SETTINGS_SIZE, pressSettings);
}

const PERMISSION_CHECK_MS = 3_000;

/** macOS tells nobody when a permission is given or taken back: it is read again. */
function watchPermissions(): void {
    let known = JSON.stringify(support());
    setInterval(() => {
        const open = settingsWindow && !settingsWindow.isDestroyed() ? settingsWindow : null;
        if (!open && !store().enabled) return;
        const now = JSON.stringify(support());
        if (now === known) return;
        known = now;
        changed();
        if (open) showSettings(open);
    }, PERMISSION_CHECK_MS).unref?.();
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
    holdShortcuts();
    if (process.platform === "darwin") watchPermissions();
    else if (process.platform === "linux") {
        void hasAccessibilityBus().then((found) => {
            describes = found;
            changed();
        });
    }
    app.on("will-quit", () => {
        engine.stop();
        clearDrawing();
        system?.close();
    });
}
