/**
 * The main window's page crashing or hanging, acted on (`page-recovery.ts`
 * holds the rules and the words): a crash reloads, a second one within a minute
 * asks, and a hang offers to reload the page - by ending its renderer, since a
 * page stuck in its own script never gets to a plain reload - or to copy the
 * diagnostics for whoever is helping. The dialog closes itself if the page
 * answers again. The events themselves are logged by `perf-watch.ts`.
 */

import { app, dialog, type BrowserWindow } from "electron";
import { crashStep, recoveryWords } from "./page-recovery";

export function watchPageHealth(window: BrowserWindow, copyDiagnostics: () => Promise<void>): void {
    const contents = window.webContents;
    let lastCrashAt: number | null = null;
    // Set while this app ends a hung renderer itself, so its crash is not counted as one.
    let ending = false;
    let asking: AbortController | null = null;

    const reload = () => {
        if (!window.isDestroyed()) contents.reload();
    };

    const ask = async (kind: "hung" | "crashed") => {
        const controller = new AbortController();
        asking = controller;
        const words = recoveryWords(app.getLocale());
        const options = {
            type: "warning" as const,
            buttons: [words.reload, kind === "hung" ? words.wait : words.close, words.copy],
            defaultId: 0,
            cancelId: 1,
            noLink: true,
            message: kind === "hung" ? words.hungMessage : words.crashedMessage,
            detail: kind === "hung" ? words.hungDetail : words.crashedDetail,
            signal: controller.signal
        };
        try {
            for (;;) {
                if (window.isDestroyed()) return;
                const { response } = await dialog.showMessageBox(window, options);
                if (controller.signal.aborted || window.isDestroyed()) return;
                if (response === 2) {
                    await copyDiagnostics();
                    continue;
                }
                if (response !== 0) return;
                if (kind === "crashed") return reload();
                ending = true;
                contents.forcefullyCrashRenderer();
                return;
            }
        } catch {
            // A dialog that cannot open leaves the window as it was.
        } finally {
            if (asking === controller) asking = null;
        }
    };

    contents.on("render-process-gone", (_event, details) => {
        asking?.abort();
        if (ending) {
            ending = false;
            return reload();
        }
        const now = Date.now();
        const step = crashStep(details.reason, now, lastCrashAt);
        if (step === "ignore") return;
        lastCrashAt = now;
        if (step === "reload") return reload();
        // Kept in the tray: no dialog out of nowhere, the page reloads when the window is shown.
        if (window.isVisible()) void ask("crashed");
    });
    window.on("show", () => {
        if (contents.isCrashed()) reload();
    });
    contents.on("unresponsive", () => {
        if (!asking && window.isVisible()) void ask("hung");
    });
    contents.on("responsive", () => asking?.abort());
}
