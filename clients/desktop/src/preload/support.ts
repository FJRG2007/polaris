/**
 * The bridges of Get help's three pages: the window, the indicator bar and the
 * hidden streaming page. The main process answers each channel only for the
 * kind of window it belongs to.
 */

import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";
import { followTextSize } from "./own-text-size";
import { SUPPORT_IPC } from "@/shared/support-ipc";
import type { HelpView, StreamCommand, StreamEvent } from "@/shared/support";

contextBridge.exposeInMainWorld("polarisSupport", {
    state: (): Promise<HelpView | null> => ipcRenderer.invoke(SUPPORT_IPC.state),
    onChanged: (listener: (view: HelpView) => void) => {
        ipcRenderer.on(SUPPORT_IPC.changed, (_event: IpcRendererEvent, view: HelpView) => listener(view));
    },
    offer: () => ipcRenderer.send(SUPPORT_IPC.offer),
    sendCode: () => ipcRenderer.send(SUPPORT_IPC.send),
    enter: (text: string) => ipcRenderer.send(SUPPORT_IPC.enter, text),
    allow: (mode: "view" | "control") => ipcRenderer.send(SUPPORT_IPC.allow, mode),
    deny: () => ipcRenderer.send(SUPPORT_IPC.deny),
    pause: (paused: boolean) => ipcRenderer.send(SUPPORT_IPC.pause, paused),
    stop: () => ipcRenderer.send(SUPPORT_IPC.stop),
    screenSettings: () => ipcRenderer.send(SUPPORT_IPC.screenSettings)
});

contextBridge.exposeInMainWorld("polarisSupportStream", {
    emit: (event: StreamEvent) => ipcRenderer.send(SUPPORT_IPC.event, event),
    onCommand: (listener: (command: StreamCommand) => void) => {
        ipcRenderer.on(SUPPORT_IPC.command, (_event: IpcRendererEvent, command: StreamCommand) => listener(command));
    }
});

followTextSize();
