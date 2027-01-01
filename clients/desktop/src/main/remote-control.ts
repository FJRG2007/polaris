/**
 * Somebody watching this computer's screen in a call controlling it, after its
 * owner allowed it in the call (the page asks; nothing here starts on its own).
 *
 * - Input arrives from the page that is sharing, already decrypted from the
 *   end-to-end session (`dashboard: lib/chat/call-control`), is checked again
 *   here (`parseControlBatch`) and typed by one PowerShell helper that compiles
 *   a small `SendInput` caller - the same no-binary approach as the keyboard
 *   hook. Pointer positions are fractions of the shared screen, mapped onto that
 *   screen only.
 * - While control lasts, an indicator stays on top of every window: who is in
 *   control, a Stop button, and a key that stops it (Ctrl+Alt+End) that works
 *   whatever window is in front. The indicator is kept out of the share itself.
 * - Control ends on Stop, the key, the page asking, the share ending or
 *   changing screen, the page navigating or closing, or the helper dying; every
 *   key and button still held is let go first.
 *
 * Windows only today: the helper needs `SendInput`. Elsewhere `available`
 * answers false and the call does not offer control of this computer.
 */

import { CHANNELS } from "@/shared/bridge";
import { holdGlobalKey } from "@/main/call-hotkeys";
import { hideFromSharing, sharedSource } from "@/main/screen-share";
import { spawnPowerShell, type SpawnTracker } from "@/main/window-track";
import { BrowserWindow, ipcMain, screen, type IpcMainInvokeEvent, type WebContents } from "electron";
import {
    indicatorHtml,
    parseControlBatch,
    parseControlStart,
    type ControlStopReason,
    type PixelRect
} from "@/shared/remote-control";
import { inputDriver, inputHelperScript, type InputDriver } from "@/main/input-helper";

export { inputHelperScript, INPUT_HELPER_SOURCE, type InputDriver } from "@/main/input-helper";

/** The key that stops control from anywhere, as an accelerator and as people read it. */
export const STOP_ACCELERATOR = "CommandOrControl+Alt+End";
export const STOP_KEYS = "Ctrl+Alt+End";

/**
 * Start typing for a remote controller, with Ctrl+Alt+End held as the way out.
 * Null when the key cannot be held; `ended` is called once if the key is pressed
 * or the helper dies.
 */
export function startInputDriver(ended: (reason: "hotkey" | "helper-failed") => void, start: SpawnTracker = spawnPowerShell): InputDriver | null {
    let closed = false;
    const fail = (reason: "hotkey" | "helper-failed") => {
        if (!closed) ended(reason);
    };
    const releaseKey = holdGlobalKey(STOP_ACCELERATOR, () => fail("hotkey"));
    if (!releaseKey) return null;
    const driver = inputDriver(start(inputHelperScript()), () => fail("helper-failed"));
    return {
        ...driver,
        close(area) {
            if (closed) return;
            closed = true;
            releaseKey();
            driver.close(area);
        }
    };
}

interface Control {
    readonly sender: WebContents;
    readonly sourceId: string;
    readonly screen: PixelRect;
    readonly driver: InputDriver;
    readonly indicator: BrowserWindow | null;
    readonly detach: () => void;
}

let active: Control | null = null;

/** The shared screen's rectangle in physical pixels, or null when what is shared is not a whole screen. */
function sharedScreen(): { sourceId: string; rect: PixelRect; dip: Electron.Rectangle; } | null {
    const source = sharedSource();
    if (!source || !source.id.startsWith("screen:")) return null;
    const display = screen.getAllDisplays().find((each) => String(each.id) === source.displayId);
    if (!display) return null;
    const rect = process.platform === "win32" ? screen.dipToScreenRect(null, display.bounds) : display.bounds;
    return { sourceId: source.id, rect, dip: display.bounds };
}

/** End control, letting go of everything held first, and tell the page why. */
export function stopControl(reason: ControlStopReason): void {
    const control = active;
    if (!control) return;
    active = null;
    control.driver.close(control.screen);
    control.detach();
    if (control.indicator && !control.indicator.isDestroyed()) control.indicator.destroy();
    if (!control.sender.isDestroyed()) control.sender.send(CHANNELS.remoteControlStopped, reason);
}

function showIndicator(text: NonNullable<ReturnType<typeof parseControlStart>>, area: Electron.Rectangle, hotkey: string | null): BrowserWindow {
    const width = Math.min(560, Math.max(320, area.width - 40));
    const indicator = new BrowserWindow({
        width,
        height: 40,
        x: Math.round(area.x + (area.width - width) / 2),
        y: area.y + 8,
        frame: false,
        resizable: false,
        movable: true,
        minimizable: false,
        maximizable: false,
        closable: false,
        skipTaskbar: true,
        focusable: false,
        alwaysOnTop: true,
        show: false,
        webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false }
    });
    indicator.setAlwaysOnTop(true, "screen-saver");
    indicator.setVisibleOnAllWorkspaces(true);
    indicator.setContentProtection(true);
    hideFromSharing(indicator);
    indicator.webContents.on("will-navigate", (event, url) => {
        event.preventDefault();
        if (url === "polaris-control:stop") stopControl("indicator");
    });
    indicator.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    void indicator.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(indicatorHtml(text, hotkey))}`);
    indicator.once("ready-to-show", () => indicator.showInactive());
    return indicator;
}

/** Start control for the page in `sender`; false when this computer cannot be controlled now. */
export function startControl(sender: WebContents, raw: unknown, start: SpawnTracker = spawnPowerShell): boolean {
    const text = parseControlStart(raw);
    const shared = sharedScreen();
    if (!text || !shared || process.platform !== "win32") return false;
    if (active) stopControl("stopped");
    const driver = startInputDriver((reason) => stopControl(reason), start);
    if (!driver) return false;
    const gone = () => stopControl("stopped");
    const navigated = (_event: unknown, _url: string, isInPlace: boolean, isMainFrame: boolean) => {
        if (isMainFrame && !isInPlace) stopControl("stopped");
    };
    sender.once("destroyed", gone);
    sender.on("did-start-navigation", navigated);
    active = {
        sender,
        sourceId: shared.sourceId,
        screen: shared.rect,
        driver,
        indicator: showIndicator(text, shared.dip, STOP_KEYS),
        detach: () => {
            if (sender.isDestroyed()) return;
            sender.off("destroyed", gone);
            sender.off("did-start-navigation", navigated);
        }
    };
    return true;
}

/** Type a batch of the controller's input; false when control is not on for this page. */
export function controlInput(sender: WebContents, raw: unknown): boolean {
    const control = active;
    if (!control || control.sender !== sender) return false;
    // The share ended or moved to another screen: what the controller sees is no longer this.
    if (sharedSource()?.id !== control.sourceId) {
        stopControl("share-ended");
        return false;
    }
    const events = parseControlBatch(raw);
    if (!events) return false;
    control.driver.apply(events, control.screen);
    return true;
}

export function registerRemoteControlIpc(allowed: (event: IpcMainInvokeEvent) => boolean): void {
    ipcMain.handle(CHANNELS.remoteControlAvailable, (event): boolean => allowed(event) && process.platform === "win32" && sharedScreen() !== null);
    ipcMain.handle(CHANNELS.remoteControlStart, (event, raw: unknown): boolean => allowed(event) && startControl(event.sender, raw));
    ipcMain.handle(CHANNELS.remoteControlInput, (event, raw: unknown): boolean => allowed(event) && controlInput(event.sender, raw));
    ipcMain.handle(CHANNELS.remoteControlStop, (event): boolean => {
        if (!allowed(event) || active?.sender !== event.sender) return false;
        stopControl("stopped");
        return true;
    });
}
