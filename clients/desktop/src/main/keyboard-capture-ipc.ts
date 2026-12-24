/**
 * Keyboard capture in the running app: the `desktop:keyboard-capture` channel a
 * remote desktop session asks on, one hook helper per window that asked, and
 * the window's own focus, minimize and close driving `captureStep`. Keys the
 * helper took go back to that window's page on `desktop:keyboard-capture-key`;
 * Ctrl+Alt+Home, or the helper dying, is `desktop:keyboard-capture-release`.
 *
 * Windows only today. Elsewhere `set` answers false and the page falls back to
 * what a browser can do (`navigator.keyboard.lock` in full screen).
 */

import { CHANNELS } from "@/shared/bridge";
import { BrowserWindow, globalShortcut, ipcMain, type IpcMainInvokeEvent } from "electron";
import { keptChords, startKeyboardHook, type KeyboardHook } from "@/main/keyboard-hook";
import { captureStep, initialCapture, type CaptureEvent, type CaptureState } from "@/shared/keyboard-capture";

interface Capture {
    state: CaptureState;
    hook: KeyboardHook;
    detach(): void;
}

const captures = new Map<number, Capture>();

/** The window's HWND as the decimal the helper reads. */
export function handleOf(buffer: Buffer): string {
    return buffer.length >= 8 ? buffer.readBigUInt64LE(0).toString() : buffer.readUInt32LE(0).toString();
}

function release(window: BrowserWindow): void {
    if (!window.isDestroyed() && !window.webContents.isDestroyed()) window.webContents.send(CHANNELS.keyboardCaptureRelease);
}

function step(window: BrowserWindow, capture: Capture, event: CaptureEvent): void {
    const { state, effects } = captureStep(capture.state, event);
    capture.state = state;
    for (const effect of effects) {
        if (effect === "hookOn") {
            // Read again on every hook: the launcher's key, a call's keys and the
            // command keys come and go while the window stays open.
            capture.hook.keep(keptChords((accelerator) => globalShortcut.isRegistered(accelerator)));
            capture.hook.on(handleOf(window.getNativeWindowHandle()));
        }
        else if (effect === "hookOff") capture.hook.off();
        else release(window);
    }
}

function stop(id: number): void {
    const capture = captures.get(id);
    if (!capture) return;
    captures.delete(id);
    capture.detach();
    capture.hook.stop();
}

function start(window: BrowserWindow): Capture {
    const id = window.id;
    const hook = startKeyboardHook({
        onKey: (key) => {
            if (!window.isDestroyed()) window.webContents.send(CHANNELS.keyboardCaptureKey, key);
        },
        onRelease: () => {
            const capture = captures.get(id);
            if (capture) step(window, capture, { type: "escape" });
        },
        onFailed: () => {
            stop(id);
            if (!window.isDestroyed()) release(window);
        },
        onExit: () => {
            if (!captures.has(id)) return;
            stop(id);
            if (!window.isDestroyed()) release(window);
        }
    });
    const on = (type: CaptureEvent["type"]) => () => {
        const capture = captures.get(id);
        if (capture) step(window, capture, { type } as CaptureEvent);
    };
    const focus = on("focus");
    const blur = on("blur");
    const minimize = on("minimize");
    const closed = () => stop(id);
    const navigated = () => stop(id);
    window.on("focus", focus);
    window.on("blur", blur);
    window.on("minimize", minimize);
    window.on("restore", focus);
    window.once("closed", closed);
    window.webContents.on("did-start-navigation", navigated);
    const capture: Capture = {
        state: initialCapture(window.isFocused()),
        hook,
        detach: () => {
            if (window.isDestroyed()) return;
            window.off("focus", focus);
            window.off("blur", blur);
            window.off("minimize", minimize);
            window.off("restore", focus);
            window.off("closed", closed);
            window.webContents.off("did-start-navigation", navigated);
        }
    };
    captures.set(id, capture);
    return capture;
}

export function registerKeyboardCaptureIpc(allowed: (event: IpcMainInvokeEvent) => boolean): void {
    ipcMain.handle(CHANNELS.keyboardCaptureSet, (event, on: unknown): boolean => {
        if (!allowed(event) || typeof on !== "boolean" || process.platform !== "win32") return false;
        const window = BrowserWindow.fromWebContents(event.sender);
        if (!window || window.isDestroyed()) return false;
        if (!on) {
            const capture = captures.get(window.id);
            if (capture) step(window, capture, { type: "sessionEnd" });
            stop(window.id);
            return true;
        }
        const capture = captures.get(window.id) ?? start(window);
        step(window, capture, { type: "want", on: true });
        return true;
    });
}
