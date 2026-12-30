/**
 * The app's windows, and the rules each kind lives by.
 *
 * Two kinds of page, never mixed in one window:
 *
 * - **Polaris windows** load the configured instance and carry the dashboard's
 *   bridge. Their main frame stays on that origin, but for a provider's round
 *   trip the instance starts (see `navigation`); a link anywhere else opens in
 *   the system browser, and a new
 *   window the dashboard opens on its own origin is another Polaris window
 *   under the same rules. A page it opens on its own origin that is not one of
 *   its screens - the live preview of an agent's server, a file - is a **page
 *   window**: the system's own frame, no bridge, the same navigation rules.
 * - **Local windows** show a page this app ships - the address form, the key
 *   form, a push - with the local bridge. They navigate nowhere. The settings
 *   can also be a **sheet**: the same page laid over a Polaris window.
 *
 * Every window is sandboxed, isolated, without Node, and without `<webview>`.
 */

import { join } from "node:path";
import { release } from "node:os";
import { textSize } from "./settings";
import { markSeason } from "./app-icon";
import { createPresenter, launchedByInstaller } from "./window-front";
import { hideFromSharing } from "./screen-share";
import { CHANNELS, SEASON_ARGUMENT, TEXT_SIZE_ARGUMENT, VERSION_ARGUMENT } from "@/shared/bridge";
import { defaultTitleBarColors, foreignPageCss, overlayHeight, tripBackScript } from "@/shared/title-bar";
import { isSoftwareCompositing, SOFTWARE_COMPOSITING_ARGUMENT } from "@/shared/compositing";
import { openExternal } from "./open-external";
import { isDashboardPage, isServerUrl, mainFrameStep, needsForeignTitleBar, openVerdict, popupChrome, tripHome } from "./navigation";
import {
    app,
    BrowserWindow,
    WebContentsView,
    nativeTheme,
    webContents,
    type BrowserWindowConstructorOptions,
    type WebContents,
    type WebPreferences
} from "electron";

export type WindowKind = "polaris" | "page" | "connect" | "api-key" | "push" | "tv" | "overlay" | "voice-widget" | "support" | "support-bar" | "support-stream" | "recovery" | "manage";

const kinds = new Map<number, WindowKind>();

/** Which kind of window a request came from, or null for anything else. */
export function kindOf(sender: WebContents): WindowKind | null {
    return kinds.get(sender.id) ?? null;
}

/** The ground a window opens on before its page paints - the dashboard's own
 *  background in each theme, so opening is not a white flash. */
function ground(): string {
    return nativeTheme.shouldUseDarkColors ? "#0b0c0e" : "#f6f6f9";
}

function preferences(preload: string | null, extra: WebPreferences = {}): WebPreferences {
    return {
        ...(preload ? { preload: join(__dirname, "..", "preload", preload) } : {}),
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        nodeIntegrationInSubFrames: false,
        webviewTag: false,
        navigateOnDragDrop: false,
        safeDialogs: true,
        ...extra
    };
}

/**
 * No title bar on a Polaris window on Windows and Linux: the page runs to the top
 * edge, and the system's own minimize, maximize and close buttons are drawn over
 * its header (the Window Controls Overlay), the way Discord and Teams look. The
 * page leaves room for them and is dragged by its header - see `app-titlebar`
 * in the dashboard - and the preload paints them in the header's colors
 * (`titleBarColors`). The system's buttons rather than drawn ones, because they
 * keep Windows' snap layouts on hover. macOS keeps its own title bar.
 */
function titleBar(): BrowserWindowConstructorOptions {
    if (process.platform === "darwin") return {};
    const colors = defaultTitleBarColors(nativeTheme.shouldUseDarkColors);
    return {
        titleBarStyle: "hidden",
        titleBarOverlay: { color: colors.background, symbolColor: colors.symbol, height: overlayHeight(1) }
    };
}

/** The app's own pages, opened at the account's text size (`preload/local.ts`). */
function localPreferences(): WebPreferences {
    // And the season the mark is drawn in, known before the page draws (`app-icon.ts`).
    const season = markSeason();
    const extra = season ? [`${SEASON_ARGUMENT}${season}`] : [];
    return preferences("local.js", { additionalArguments: [`${TEXT_SIZE_ARGUMENT}${textSize()}`, ...extra] });
}

/** Whether this run draws its windows without the graphics card (`shared/compositing.ts`). */
function softwareCompositing(): boolean {
    try {
        return isSoftwareCompositing(app.getGPUFeatureStatus());
    } catch {
        return false;
    }
}

let drawnInSoftware: boolean | null = null;

/** Tells every Polaris window when the run moves to or off software compositing (a GPU process that died, a late answer). */
function followSoftwareCompositing(): void {
    if (drawnInSoftware !== null) return;
    drawnInSoftware = softwareCompositing();
    const check = () => {
        const now = softwareCompositing();
        if (now === drawnInSoftware) return;
        drawnInSoftware = now;
        for (const [id, kind] of kinds) {
            const contents = kind === "polaris" ? webContents.fromId(id) : undefined;
            if (contents && !contents.isDestroyed()) contents.send(CHANNELS.softwareCompositing, now);
        }
    };
    app.on("gpu-info-update", check);
    app.on("child-process-gone", (_event, details) => {
        if (details.type === "GPU") check();
    });
}

function polarisPreferences(): WebPreferences {
    const extra = softwareCompositing() ? [SOFTWARE_COMPOSITING_ARGUMENT] : [];
    // A call keeps running behind a full-screen game, which is when a window is hidden.
    return preferences("app.js", { backgroundThrottling: false, additionalArguments: [`${VERSION_ARGUMENT}${app.getVersion()}`, ...extra] });
}

/** A page window's: no preload, so no bridge of any kind. */
function pagePreferences(): WebPreferences {
    return preferences(null);
}

function register(contents: WebContents, kind: WindowKind): void {
    const id = contents.id;
    kinds.set(id, kind);
    contents.once("destroyed", () => kinds.delete(id));
    contents.on("will-attach-webview", (event) => event.preventDefault());
    if (kind !== "polaris") return;
    followSoftwareCompositing();
    contents.on("dom-ready", () => {
        if (!contents.isDestroyed()) contents.send(CHANNELS.softwareCompositing, softwareCompositing());
    });
}

/** Shows a window, in front on the installer's first run (`window-front.ts`). */
const present = createPresenter(launchedByInstaller(process.platform, process.argv));

function windowOptions(options: BrowserWindowConstructorOptions): BrowserWindowConstructorOptions {
    return {
        backgroundColor: ground(),
        show: false,
        autoHideMenuBar: false,
        // Windows and macOS take the icon from the executable; Linux from here.
        ...(process.platform === "linux" ? { icon: join(__dirname, "..", "icon.png") } : {}),
        ...options
    };
}

/** The isolated world the way back from a provider's page runs in. */
const TRIP_BACK_WORLD = 1092;

/**
 * Hold a Polaris window to its origin: the main frame stays on the server,
 * anything else on the web goes to the system browser, and nothing else goes
 * anywhere - except during a provider's round trip the server started (see
 * `navigation`). Frames inside the page are the page's business. Read per
 * event, so a changed server applies at once. `overlay` is whether the window's
 * title bar is hidden under the system's buttons (`titleBar`).
 */
function contain(contents: WebContents, server: () => string | null, overlay: boolean): void {
    let trip = false;
    // The last screen of the dashboard shown: where a provider's page goes back to.
    let home: string | null = null;
    const seen = (url: string) => {
        const origin = server();
        if (origin && isDashboardPage(url, origin)) home = url;
    };
    const guard = (event: { preventDefault: () => void; readonly url: string; readonly isMainFrame: boolean; }) => {
        if (!event.isMainFrame) return;
        const origin = server();
        const step = origin ? mainFrameStep(event.url, origin, trip) : { verdict: openVerdict(event.url, null), trip: false };
        trip = step.trip;
        if (step.verdict === "allow") return;
        event.preventDefault();
        if (step.verdict === "external") openExternal(event.url);
    };
    contents.on("will-navigate", guard);
    contents.on("will-redirect", guard);
    // A provider's page, or one of the Polaris's that is not a screen of the
    // dashboard, has no header to sit the window buttons in or to drag the
    // window by, and no preload that may report its colors.
    contents.on("dom-ready", () => {
        const origin = server();
        if (process.platform === "darwin" || !overlay || !origin || !needsForeignTitleBar(contents.getURL(), origin)) return;
        const colors = defaultTitleBarColors(nativeTheme.shouldUseDarkColors);
        BrowserWindow.fromWebContents(contents)?.setTitleBarOverlay({
            color: colors.background,
            symbolColor: colors.symbol,
            height: overlayHeight(contents.getZoomFactor())
        });
        void contents.insertCSS(foreignPageCss(colors.background));
    });
    // Out on a provider's round trip, its page gets a button back (BUG-0392).
    contents.on("dom-ready", () => {
        const origin = server();
        const url = contents.getURL();
        if (!trip || !origin || isServerUrl(url, origin)) return;
        const inBand = process.platform !== "darwin" && overlay;
        const shortcut = process.platform === "darwin" ? "Cmd+[" : "Alt+Left";
        void contents
            .executeJavaScriptInIsolatedWorld(TRIP_BACK_WORLD, [{ code: tripBackScript(tripHome(home, origin), inBand, shortcut) }])
            .catch(() => undefined);
    });
    contents.on("did-navigate-in-page", (_event, url, isMainFrame) => {
        if (isMainFrame) seen(url);
    });
    contents.on("did-navigate", (_event, url) => {
        seen(url);
        const origin = server();
        if (!trip || !origin || !isServerUrl(url, origin)) return;
        trip = false;
        contents.navigationHistory.clear();
    });
    contents.setWindowOpenHandler(({ url }) => {
        const origin = server();
        const verdict = openVerdict(url, origin);
        if (verdict === "allow" && origin && popupChrome(url, origin) === "native") {
            // Not a screen of the dashboard, so nothing on it drags a hidden
            // title bar: the system's frame moves, resizes and snaps it.
            return {
                action: "allow",
                overrideBrowserWindowOptions: windowOptions({
                    width: 1100,
                    height: 760,
                    minWidth: 320,
                    minHeight: 240,
                    show: true,
                    webPreferences: pagePreferences()
                })
            };
        }
        if (verdict === "allow") {
            return {
                action: "allow",
                overrideBrowserWindowOptions: windowOptions({
                    ...titleBar(),
                    width: 1100,
                    height: 760,
                    show: true,
                    webPreferences: polarisPreferences()
                })
            };
        }
        if (verdict === "external") openExternal(url);
        return { action: "deny" };
    });
    contents.on("did-create-window", (child, { url }) => {
        const origin = server();
        // Decided again from the same URL the handler saw; with no server by now
        // it is the window without the bridge.
        const chrome = origin ? popupChrome(url, origin) : "native";
        register(child.webContents, chrome === "overlay" ? "polaris" : "page");
        contain(child.webContents, server, chrome === "overlay" && process.platform !== "darwin");
    });
}

/** A window on the Polaris at `url`. */
export function openPolarisWindow(
    url: string,
    server: () => string | null,
    options: {
        readonly title?: string;
        readonly width?: number;
        readonly height?: number;
        readonly x?: number;
        readonly y?: number;
        readonly maximized?: boolean;
        /** Made but kept off screen until somebody asks for it (the tray). */
        readonly hidden?: boolean;
    } = {}
): BrowserWindow {
    const window = new BrowserWindow(
        windowOptions({
            ...titleBar(),
            title: options.title ?? "Polaris",
            width: options.width ?? 1280,
            height: options.height ?? 820,
            ...(options.x === undefined ? {} : { x: options.x, y: options.y }),
            minWidth: 360,
            minHeight: 480,
            webPreferences: polarisPreferences()
        })
    );
    register(window.webContents, "polaris");
    contain(window.webContents, server, process.platform !== "darwin");
    // Whether anybody can see it, for the page's decorative animations: the
    // page cannot read it itself while background throttling is off.
    const tellShown = (shown: boolean) => {
        if (!window.isDestroyed()) window.webContents.send(CHANNELS.windowShown, shown);
    };
    window.on("minimize", () => tellShown(false));
    window.on("hide", () => tellShown(false));
    window.on("restore", () => tellShown(window.isVisible()));
    window.on("show", () => tellShown(!window.isMinimized()));
    // The page's own <title> is kept for the main window; a window opened for one
    // job keeps the name it was given, so two log windows can be told apart.
    if (options.title) window.on("page-title-updated", (event) => event.preventDefault());
    const { x, y, width, height, maximized, hidden } = options;
    window.once("ready-to-show", () => {
        // Asked again now it exists: a window made on a monitor of another scale
        // takes its size from the one it was made on. It is not on screen yet.
        if (x !== undefined && y !== undefined && width && height) {
            window.setBounds({ x, y, width, height });
        }
        if (hidden) {
            // Maximizing shows a window, so it waits for the first time it is.
            if (maximized) window.once("show", () => window.maximize());
            return;
        }
        if (maximized) window.maximize();
        present(window);
    });
    void window.loadURL(url);
    return window;
}

/** The Windows build number, `10.0.<build>`; 0 when it cannot be read. */
function windowsBuild(): number {
    return Number(release().split(".")[2]) || 0;
}

/**
 * Keep a window out of screenshots and recordings, or let it back in. Before
 * Windows 10 2004 a protected window is captured black rather than left out,
 * so there it is left alone. Asked by the dashboard while a view-once file is
 * on screen.
 */
export function protectFromCapture(window: BrowserWindow, on: boolean): void {
    if (window.isDestroyed()) return;
    if (process.platform === "win32" && windowsBuild() < 19041) return;
    window.setContentProtection(on);
}

/**
 * The see-through window strokes are drawn in, over a whole display or over
 * one shared window (`annotate-overlay` moves it with that window).
 *
 * It takes no clicks and no focus, so the person sharing goes on using their
 * screen underneath it, and it is kept out of screen captures where the system
 * allows that (Windows 10 2004 and later, macOS), so the share does not carry
 * the strokes a second time behind the ones the room already draws.
 */
export function openOverlayWindow(bounds: { readonly x: number; readonly y: number; readonly width: number; readonly height: number; }): BrowserWindow {
    const window = new BrowserWindow({
        ...bounds,
        show: false,
        frame: false,
        transparent: true,
        backgroundColor: "#00000000",
        hasShadow: false,
        resizable: false,
        movable: false,
        minimizable: false,
        maximizable: false,
        fullscreenable: false,
        focusable: false,
        skipTaskbar: true,
        alwaysOnTop: true,
        webPreferences: localPreferences()
    });
    register(window.webContents, "overlay");
    hideFromSharing(window);
    window.setIgnoreMouseEvents(true);
    // Before Windows 10 2004 a protected window is captured black rather than
    // left out, which would black out the whole share.
    if (process.platform !== "win32" || windowsBuild() >= 19041) window.setContentProtection(true);
    window.setAlwaysOnTop(true, "screen-saver");
    window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    window.webContents.on("will-navigate", (event) => event.preventDefault());
    window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    void window.loadFile(join(__dirname, "..", "renderer", "overlay.html"));
    return window;
}

/**
 * The overlay layer's window (it holds the voice widget): see-through, over a
 * display's work area, over everything - a game
 * running windowed or borderless included - and never in the taskbar. It takes
 * no focus, so a press on it does not take the keyboard from the game, and
 * clicks go through it until it is unlocked (`voice-widget`). Kept out of
 * screen captures where the system allows it, like the drawing overlay, so a
 * share does not show it.
 */
export function openVoiceWidgetWindow(bounds: { readonly x: number; readonly y: number; readonly width: number; readonly height: number; }): BrowserWindow {
    const window = new BrowserWindow({
        ...bounds,
        show: false,
        frame: false,
        transparent: true,
        backgroundColor: "#00000000",
        hasShadow: false,
        resizable: false,
        minimizable: false,
        maximizable: false,
        fullscreenable: false,
        focusable: false,
        skipTaskbar: true,
        alwaysOnTop: true,
        webPreferences: localPreferences()
    });
    register(window.webContents, "voice-widget");
    hideFromSharing(window);
    window.setIgnoreMouseEvents(true, { forward: true });
    if (process.platform !== "win32" || windowsBuild() >= 19041) window.setContentProtection(true);
    window.setAlwaysOnTop(true, "screen-saver");
    window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    window.webContents.on("will-navigate", (event) => event.preventDefault());
    window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    void window.loadFile(join(__dirname, "..", "renderer", "voice-widget.html"));
    return window;
}

/** A local page laid over a window as a sheet rather than given a window of its own. */
export interface LocalSheet {
    focus(): void;
    close(): void;
    isDestroyed(): boolean;
}

/** The sheet's page for each Polaris window, loaded once and kept between visits. */
const warmSheets = new WeakMap<BrowserWindow, WebContentsView>();

/** The sheet's page for `parent`, made and loaded now if it is not yet: out of sight until opened. */
function sheetView(parent: BrowserWindow, kind: "connect"): WebContentsView {
    const kept = warmSheets.get(parent);
    if (kept && !kept.webContents.isDestroyed()) return kept;
    const view = new WebContentsView({ webPreferences: localPreferences() });
    view.setBackgroundColor("#00000000");
    const contents = view.webContents;
    register(contents, kind);
    contents.on("will-navigate", (event) => event.preventDefault());
    contents.setWindowOpenHandler(() => ({ action: "deny" }));
    warmSheets.set(parent, view);
    parent.once("closed", () => {
        warmSheets.delete(parent);
        if (!contents.isDestroyed()) contents.close();
    });
    // A page whose process died is not shown again; the next opening makes a new one.
    contents.once("render-process-gone", () => {
        if (warmSheets.get(parent) === view) warmSheets.delete(parent);
        setImmediate(() => {
            if (!contents.isDestroyed()) contents.close();
        });
    });
    void contents.loadFile(join(__dirname, "..", "renderer", `${kind}.html`), { query: { sheet: "1" } });
    return view;
}

/**
 * Loads the sheet's page ahead of time, out of sight, so the first time it is
 * opened it is drawn at once instead of a fresh page starting cold.
 */
export function warmLocalSheet(parent: BrowserWindow, kind: "connect"): void {
    if (!parent.isDestroyed()) sheetView(parent, kind);
}

/**
 * The settings over the Polaris window they belong to, filling it the way the
 * host's own Settings do, instead of a second window appearing beside it. Same
 * page, same bridge and the same rules as a local window; the page is told
 * with `?sheet`. The page is kept loaded while its window lives: put away, it
 * is only taken off the window, and opened again it is put back and told so
 * (`connectShown`), so it reads its state anew without loading again. It goes
 * with its window, and says it was put away through `onClosed`.
 */
export function openLocalSheet(parent: BrowserWindow, kind: "connect", onClosed: () => void): LocalSheet {
    const view = sheetView(parent, kind);
    const contents = view.webContents;
    const fit = () => {
        if (parent.isDestroyed()) return;
        const [width = 0, height = 0] = parent.getContentSize();
        view.setBounds({ x: 0, y: 0, width, height });
    };
    const RESIZES = ["resize", "maximize", "unmaximize", "enter-full-screen", "leave-full-screen"] as const;
    let closed = false;
    const close = () => {
        if (closed) return;
        closed = true;
        for (const event of RESIZES) parent.off(event as "resize", fit);
        parent.off("closed", close);
        contents.off("render-process-gone", close);
        if (!parent.isDestroyed()) {
            parent.contentView.removeChildView(view);
            parent.webContents.focus();
        }
        onClosed();
    };

    fit();
    for (const event of RESIZES) parent.on(event as "resize", fit);
    parent.once("closed", close);
    contents.once("render-process-gone", close);
    parent.contentView.addChildView(view);
    if (contents.isLoading()) contents.once("did-finish-load", () => contents.focus());
    else {
        contents.send(CHANNELS.connectShown);
        contents.focus();
    }
    return { focus: () => contents.focus(), close, isDestroyed: () => closed };
}

/**
 * The app's recovery screen over a Polaris window whose page failed. Its own
 * page in its own renderer, so a crashed or hung page beneath does not stop it
 * drawing. Returns the way to take it off.
 */
export function attachRecoveryView(parent: BrowserWindow): () => void {
    const view = new WebContentsView({ webPreferences: localPreferences() });
    const contents = view.webContents;
    register(contents, "recovery");
    contents.on("will-navigate", (event) => event.preventDefault());
    contents.setWindowOpenHandler(() => ({ action: "deny" }));
    const fit = () => {
        if (parent.isDestroyed()) return;
        const [width = 0, height = 0] = parent.getContentSize();
        view.setBounds({ x: 0, y: 0, width, height });
    };
    const RESIZES = ["resize", "maximize", "unmaximize", "enter-full-screen", "leave-full-screen"] as const;
    let closed = false;
    const close = () => {
        if (closed) return;
        closed = true;
        if (!parent.isDestroyed()) {
            for (const event of RESIZES) parent.off(event as "resize", fit);
            parent.contentView.removeChildView(view);
        }
        if (!contents.isDestroyed()) contents.close();
    };
    fit();
    for (const event of RESIZES) parent.on(event as "resize", fit);
    parent.once("closed", close);
    void contents.loadFile(join(__dirname, "..", "renderer", "recovery.html"));
    parent.contentView.addChildView(view);
    return close;
}

/** A window showing one of this app's own pages. */
export function openLocalWindow(
    kind: Exclude<WindowKind, "polaris" | "page" | "overlay">,
    options: { readonly title: string; readonly width: number; readonly height: number; readonly parent?: BrowserWindow; }
): BrowserWindow {
    const window = new BrowserWindow(
        windowOptions({
            title: options.title,
            width: options.width,
            height: options.height,
            minWidth: 360,
            minHeight: 320,
            parent: options.parent,
            modal: false,
            webPreferences: localPreferences()
        })
    );
    register(window.webContents, kind);
    window.webContents.on("will-navigate", (event) => event.preventDefault());
    window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    window.on("page-title-updated", (event) => event.preventDefault());
    window.once("ready-to-show", () => present(window));
    void window.loadFile(join(__dirname, "..", "renderer", `${kind}.html`));
    return window;
}

// --- Get help (`main/support`) -------------------------------------------------

function supportPreferences(extra: WebPreferences = {}): WebPreferences {
    return preferences("support.js", { additionalArguments: [`${TEXT_SIZE_ARGUMENT}${textSize()}`], ...extra });
}

function held(window: BrowserWindow, kind: "support" | "support-bar" | "support-stream"): BrowserWindow {
    register(window.webContents, kind);
    window.webContents.on("will-navigate", (event) => event.preventDefault());
    window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    window.on("page-title-updated", (event) => event.preventDefault());
    return window;
}

/** The Get help window: the code, the prompt and Stop. */
export function openSupportWindow(): BrowserWindow {
    const window = held(
        new BrowserWindow(windowOptions({ title: "Get help - Polaris", width: 460, height: 560, minWidth: 360, minHeight: 420, webPreferences: supportPreferences() })),
        "support"
    );
    window.once("ready-to-show", () => present(window));
    void window.loadFile(join(__dirname, "..", "renderer", "support.html"));
    return window;
}

/**
 * The indicator: over everything, on the display `bounds` is on, with no way to
 * close it but Stop, and out of the capture where the system allows it.
 */
export function openSupportBar(bounds: { readonly x: number; readonly y: number; readonly width: number; readonly height: number; }): BrowserWindow {
    const window = held(
        new BrowserWindow({
            ...bounds,
            show: false,
            frame: false,
            resizable: false,
            minimizable: false,
            maximizable: false,
            fullscreenable: false,
            closable: false,
            focusable: false,
            skipTaskbar: true,
            alwaysOnTop: true,
            backgroundColor: ground(),
            webPreferences: supportPreferences()
        }),
        "support-bar"
    );
    if (process.platform !== "win32" || windowsBuild() >= 19041) window.setContentProtection(true);
    window.setAlwaysOnTop(true, "screen-saver");
    window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    window.once("ready-to-show", () => window.showInactive());
    void window.loadFile(join(__dirname, "..", "renderer", "support-bar.html"));
    return window;
}

/** The hidden page that streams; the caller loads it, on its own session. */
export function openSupportStream(partition: Electron.Session): BrowserWindow {
    return held(new BrowserWindow({ show: false, webPreferences: supportPreferences({ session: partition, backgroundThrottling: false }) }), "support-stream");
}
