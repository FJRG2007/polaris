/**
 * The bridge for the pages this app draws itself: `window.polarisLocal`.
 *
 * The main process answers each channel only for the kind of window it belongs
 * to, so the address form cannot start a push and the push window cannot read
 * the key form's state.
 */

import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";
import type { MarkInput } from "@/shared/annotate";
import type { WidgetView } from "@/shared/voice-widget";
import { followTextSize } from "./own-text-size";
import { CHANNELS, SEASON_ARGUMENT, type PolarisLocal, type PushEvent, type TvInstallState } from "@/shared/bridge";

/** Hear a channel that carries nothing; returns the way to stop. */
function heard(channel: string, listener: () => void): () => void {
    const handler = () => listener();
    ipcRenderer.on(channel, handler);
    return () => void ipcRenderer.removeListener(channel, handler);
}

const bridge: PolarisLocal = {
    season: process.argv.find((arg) => arg.startsWith(SEASON_ARGUMENT))?.slice(SEASON_ARGUMENT.length) ?? null,
    manage: {
        call: (request) => ipcRenderer.invoke(CHANNELS.manage, request),
        onChanged: (listener) => heard(CHANNELS.manageChanged, listener)
    },
    plugins: {
        get: () => ipcRenderer.invoke(CHANNELS.pluginsGet),
        refresh: () => ipcRenderer.invoke(CHANNELS.pluginsRefresh),
        install: (id, accepted, requires) => ipcRenderer.invoke(CHANNELS.pluginsInstall, id, accepted, requires),
        uninstall: (id) => ipcRenderer.invoke(CHANNELS.pluginsUninstall, id),
        setEnabled: (id, enabled) => ipcRenderer.invoke(CHANNELS.pluginsEnable, id, enabled),
        runAction: (id, action) => ipcRenderer.invoke(CHANNELS.pluginsAction, id, action),
        onChanged: (listener) => heard(CHANNELS.pluginsChanged, listener)
    },
    recovery: {
        state: () => ipcRenderer.invoke(CHANNELS.recoveryState),
        act: (action) => ipcRenderer.invoke(CHANNELS.recoveryAct, action),
        onChanged: (listener) => heard(CHANNELS.recoveryChanged, listener)
    },
    connect: {
        manage: () => ipcRenderer.invoke(CHANNELS.connectManage),
        state: () => ipcRenderer.invoke(CHANNELS.connectState),
        submit: (address, name) => ipcRenderer.invoke(CHANNELS.connectSubmit, { address, name: name ?? "" }),
        check: (address) => ipcRenderer.invoke(CHANNELS.connectCheck, address),
        switchTo: (origin) => ipcRenderer.invoke(CHANNELS.connectSwitch, origin),
        close: () => ipcRenderer.invoke(CHANNELS.connectClose),
        getHelp: () => ipcRenderer.invoke(CHANNELS.connectGetHelp),
        onShown: (listener) => {
            const heard = () => listener();
            ipcRenderer.on(CHANNELS.connectShown, heard);
            return () => void ipcRenderer.removeListener(CHANNELS.connectShown, heard);
        },
        openOnHost: (path) => ipcRenderer.invoke(CHANNELS.connectOpenOnHost, path)
    },
    apiKey: {
        state: () => ipcRenderer.invoke(CHANNELS.keyState),
        submit: (key) => ipcRenderer.invoke(CHANNELS.keySubmit, key),
        cancel: () => ipcRenderer.invoke(CHANNELS.keyCancel),
        openKeys: () => ipcRenderer.invoke(CHANNELS.keyOpen)
    },
    push: {
        state: () => ipcRenderer.invoke(CHANNELS.pushState),
        chooseFolder: () => ipcRenderer.invoke(CHANNELS.pushChoose),
        start: (input) => ipcRenderer.invoke(CHANNELS.pushStart, input),
        cancel: () => ipcRenderer.invoke(CHANNELS.pushCancel),
        openService: () => ipcRenderer.invoke(CHANNELS.pushOpenService),
        onEvent: (listener) => {
            const handler = (_event: IpcRendererEvent, payload: PushEvent) => listener(payload);
            ipcRenderer.on(CHANNELS.pushEvent, handler);
            return () => ipcRenderer.removeListener(CHANNELS.pushEvent, handler);
        }
    },
    tv: {
        state: () => ipcRenderer.invoke(CHANNELS.tvState),
        find: () => ipcRenderer.invoke(CHANNELS.tvFind),
        findUsb: () => ipcRenderer.invoke(CHANNELS.tvFindUsb),
        cancel: () => ipcRenderer.invoke(CHANNELS.tvCancel),
        start: (input) => ipcRenderer.invoke(CHANNELS.tvStart, input),
        onState: (listener) => {
            const handler = (_event: IpcRendererEvent, state: TvInstallState) => listener(state);
            ipcRenderer.on(CHANNELS.tvEvent, handler);
            return () => ipcRenderer.removeListener(CHANNELS.tvEvent, handler);
        }
    },
    overlay: {
        onStroke: (listener) => {
            const handler = (_event: IpcRendererEvent, stroke: MarkInput) => listener(stroke);
            ipcRenderer.on(CHANNELS.overlayStroke, handler);
            return () => ipcRenderer.removeListener(CHANNELS.overlayStroke, handler);
        }
    },
    voiceWidget: {
        onView: (listener) => {
            const handler = (_event: IpcRendererEvent, view: WidgetView | null) => listener(view);
            ipcRenderer.on(CHANNELS.widgetView, handler);
            return () => ipcRenderer.removeListener(CHANNELS.widgetView, handler);
        },
        act: (action) => ipcRenderer.invoke(CHANNELS.widgetAction, action),
        clickable: (on) => ipcRenderer.invoke(CHANNELS.widgetClickable, on),
        place: (place) => ipcRenderer.invoke(CHANNELS.widgetPlace, place)
    }
};

contextBridge.exposeInMainWorld("polarisLocal", bridge);

followTextSize();
