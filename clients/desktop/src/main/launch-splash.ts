/**
 * The small window a start shows while it asks about an update
 * (`launch-update.ts`): one line saying which phase it is in. No preload and
 * no script; each phase loads a new page of plain text.
 */

import type { LaunchPhase } from "./launch-update";
import { BrowserWindow, nativeTheme } from "electron";

export function phaseText(phase: LaunchPhase): string {
    if (phase.kind === "checking") return "Checking for updates";
    if (phase.kind === "updating") return `Updating to ${phase.version}`;
    return "Starting";
}

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

/** The splash page; `text` carries a release name, so it is escaped. */
export function splashHtml(text: string, dark: boolean): string {
    const safe = text.replace(/[&<>"']/g, (char) => ESCAPES[char] ?? char);
    const [ground, ink] = dark ? ["#0b0c0e", "#e8e9ee"] : ["#f6f6f9", "#18191d"];
    return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><title>Polaris</title><style>html,body{margin:0;height:100%;background:${ground};color:${ink};font:14px system-ui,sans-serif;display:flex;align-items:center;justify-content:center;user-select:none;-webkit-app-region:drag}p{margin:0 16px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}</style></head><body><p>${safe}</p></body></html>`;
}

export interface LaunchSplash {
    show(phase: LaunchPhase): void;
    close(): void;
}

export function openLaunchSplash(): LaunchSplash {
    const window = new BrowserWindow({
        width: 320,
        height: 120,
        show: false,
        frame: false,
        resizable: false,
        maximizable: false,
        fullscreenable: false,
        center: true,
        title: "Polaris",
        backgroundColor: nativeTheme.shouldUseDarkColors ? "#0b0c0e" : "#f6f6f9",
        webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false }
    });
    window.once("ready-to-show", () => {
        if (!window.isDestroyed()) window.show();
    });
    // Nothing on it opens or navigates anywhere.
    window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    window.webContents.on("will-navigate", (event) => event.preventDefault());
    return {
        show(phase) {
            if (window.isDestroyed()) return;
            const html = splashHtml(phaseText(phase), nativeTheme.shouldUseDarkColors);
            void window.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`).catch(() => undefined);
        },
        close() {
            if (!window.isDestroyed()) window.destroy();
        }
    };
}
