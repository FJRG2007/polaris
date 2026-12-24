/**
 * The IPC behind "Direct from this computer": the page asks whether this
 * computer can reach a remote desktop, and for a loopback address and ticket to
 * open it through remote-desktop-gateway.ts.
 */

import { CHANNELS } from "@/shared/bridge";
import * as gateway from "./remote-desktop-gateway";
import { ipcMain, type IpcMainInvokeEvent } from "electron";
import { remoteDesktopTarget, type OpenResult, type ProbeResult } from "@/shared/remote-desktop";

export function registerRemoteDesktopIpc(fromPolaris: (event: IpcMainInvokeEvent) => boolean): void {
    ipcMain.handle(CHANNELS.remoteDesktopProbe, async (event, target: unknown): Promise<ProbeResult> => {
        const input = remoteDesktopTarget.safeParse(target);
        if (!fromPolaris(event) || !input.success) return { reachable: false, reason: "unreachable" };
        return gateway.probe(input.data);
    });
    ipcMain.handle(CHANNELS.remoteDesktopOpen, async (event, target: unknown): Promise<OpenResult> => {
        const input = remoteDesktopTarget.safeParse(target);
        // The ticket is bound to the page that asked, so only that page can use it.
        const origin = event.senderFrame?.origin;
        if (!fromPolaris(event) || !input.success || !origin || origin === "null") return { ok: false, error: "invalid" };
        return gateway.open(input.data, origin).catch(() => ({ ok: false, error: "failed" }) as const);
    });
}
