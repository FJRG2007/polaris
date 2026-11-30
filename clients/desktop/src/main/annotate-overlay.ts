/**
 * Strokes the call draws on this computer's share, shown on the sharer's own
 * screen - over the shared display, or over the shared window - the way Slack
 * shows them.
 *
 * The dashboard hands over every stroke it believed (`drawOnShare`, or
 * `markOnShare` with the author's name); the first one opens a see-through,
 * click-through window (`openOverlayWindow`) over what is shared, and the
 * window draws and fades them. A whole screen is covered by its display's
 * bounds. A window share is followed on Windows by `window-track`: the overlay
 * moves and resizes with the window, hides while it is minimized or on another
 * desktop, and closes with it. A window share elsewhere (macOS, Linux) has no
 * overlay: there is no reader for another program's window there, and the
 * page says the marks show only to the others.
 *
 * The overlay is kept out of captures (`setContentProtection`), so the share
 * never carries the marks a second time behind the ones the room draws.
 * Closed when the share ends, and on its own once nothing has been drawn for
 * a while.
 */

import { CHANNELS } from "@/shared/bridge";
import { sharedSource } from "./screen-share";
import { openOverlayWindow } from "./windows";
import type { MarkInput } from "@/shared/annotate";
import { screen, type BrowserWindow } from "electron";
import { trackWindow, type WindowTracker } from "./window-track";
import { displayFor, shareTarget, windowOverlayBounds, type Rect, type ShareTarget, type WindowState } from "@/shared/share-target";

/** How long the window stays after the last stroke, with nothing to draw. */
const IDLE_MS = 30_000;
/** Strokes held while the window loads. */
const QUEUE_MAX = 256;

interface Overlay {
    /** Which share it covers: `display:<id>` or `window:<handle>`. */
    readonly target: string;
    window: BrowserWindow | null;
    ready: boolean;
    /** Whether what it covers is on screen now; a hidden window draws nothing. */
    shown: boolean;
    /** Where it was last placed. */
    bounds: Rect | null;
    readonly queued: MarkInput[];
    tracker: WindowTracker | null;
}

let overlay: Overlay | null = null;
let idle: ReturnType<typeof setTimeout> | null = null;

/** What the current share is, as something an overlay can cover. */
function currentTarget(): { readonly key: string; readonly target: ShareTarget; readonly bounds: Rect | null; } | null {
    const source = sharedSource();
    if (!source) return null;
    const target = shareTarget(source.id, source.displayId);
    if (!target) return null;
    if (target.kind === "screen") {
        const display = displayFor(screen.getAllDisplays(), target.displayId);
        return display ? { key: `display:${display.id}`, target, bounds: display.bounds } : null;
    }
    // Another program's window can only be followed on Windows.
    if (process.platform !== "win32") return null;
    return { key: `window:${target.handle}`, target, bounds: null };
}

function send(opened: Overlay, mark: MarkInput): void {
    if (opened.window && opened.ready && opened.shown) opened.window.webContents.send(CHANNELS.overlayStroke, mark);
    // A mark made while the shared window is minimized is not seen by the
    // room either; replayed later it would show something long finished.
    else if (opened.window && opened.ready) return;
    else if (opened.queued.length < QUEUE_MAX) opened.queued.push(mark);
}

function flush(opened: Overlay): void {
    if (!opened.window || !opened.ready || !opened.shown) return;
    for (const mark of opened.queued.splice(0)) opened.window.webContents.send(CHANNELS.overlayStroke, mark);
}

function createWindow(opened: Overlay, bounds: Rect): void {
    opened.bounds = bounds;
    const window = openOverlayWindow(bounds);
    opened.window = window;
    window.webContents.once("did-finish-load", () => {
        opened.ready = true;
        if (opened.shown) {
            window.showInactive();
            // A window made on a display of another scale can come up sized
            // for the first one; placing it again once shown settles it.
            if (opened.bounds) window.setBounds(opened.bounds);
        }
        flush(opened);
    });
    window.once("closed", () => {
        if (overlay === opened) stopDrawing();
    });
}

/** A reading of the shared window: follow it, hide with it, close with it. */
function follow(opened: Overlay, state: WindowState): void {
    if (overlay !== opened) return;
    if (state.state === "gone") {
        stopDrawing();
        return;
    }
    const bounds = state.state === "shown" ? windowOverlayBounds(state.rect, (rect) => screen.screenToDipRect(null, rect)) : null;
    if (!bounds) {
        opened.shown = false;
        opened.queued.length = 0;
        opened.window?.hide();
        return;
    }
    opened.shown = true;
    if (!opened.window) {
        createWindow(opened, bounds);
        return;
    }
    opened.bounds = bounds;
    opened.window.setBounds(bounds);
    if (opened.ready && !opened.window.isVisible()) opened.window.showInactive();
    flush(opened);
}

function open(key: string, target: ShareTarget, bounds: Rect | null): Overlay {
    const opened: Overlay = { target: key, window: null, ready: false, shown: bounds !== null, bounds: null, queued: [], tracker: null };
    if (bounds) createWindow(opened, bounds);
    // The window is made at the first reading of where the shared window is.
    else if (target.kind === "window") opened.tracker = trackWindow(target.handle, (state) => follow(opened, state));
    return opened;
}

/** Whether what is being shared now is something the strokes can be shown on. */
export function canDrawOnShare(): boolean {
    return currentTarget() !== null;
}

/** Show one stroke over the share. False when there is nothing to show it on. */
export function drawOnShare(mark: MarkInput): boolean {
    const current = currentTarget();
    if (!current) return false;
    // A share moved to another display or window starts over there.
    if (overlay && (overlay.target !== current.key || overlay.window?.isDestroyed())) stopDrawing();
    overlay ??= open(current.key, current.target, current.bounds);
    send(overlay, mark);
    if (idle) clearTimeout(idle);
    idle = setTimeout(stopDrawing, IDLE_MS);
    return true;
}

export function stopDrawing(): void {
    if (idle) clearTimeout(idle);
    idle = null;
    const current = overlay;
    overlay = null;
    current?.tracker?.stop();
    if (current?.window && !current.window.isDestroyed()) current.window.destroy();
}
