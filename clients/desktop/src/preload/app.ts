/**
 * The bridge the dashboard sees: `window.polarisDesktop`.
 *
 * Runs sandboxed, with context isolation - the page gets these functions and
 * nothing of Node or of Electron. Each one is a single IPC request whose
 * arguments the main process validates again and whose sender it checks is the
 * configured Polaris; this file only shapes the calls.
 */

import { contextBridge, ipcRenderer, webFrame } from "electron";
import { followTitleBarColors } from "@/shared/title-bar";
import { reportTextSize } from "./text-size";
import { followSoftwareCompositing, markSoftwareCompositing } from "./compositing";
import { watchPagePerformance } from "./perf-watch";
import { holdOutsideLinks } from "./outside-links";
import { readLinkNotice, showLinkNotice } from "./link-notice";
import { checkPageCode } from "./integrity";
import { readRelaunch } from "@/shared/relaunch";
import { readUpdateReady } from "@/shared/update-ready";
import { readUpdateCheck } from "@/shared/update-check";
import type { CallHotkey } from "@/shared/call-hotkeys";
import type { CapturedKey } from "@/shared/keyboard-capture";
import type { ReleaseInstallProgress } from "@/shared/release-install";
import type { CallPageAction, VoiceAction } from "@/shared/voice-widget";
import {
    CHANNELS,
    VERSION_ARGUMENT,
    type ComputerState,
    type GameActivity,
    type MusicActivity,
    type NoticeAction,
    type NoticeReply,
    type PolarisDesktop,
    type TvInstallState
} from "@/shared/bridge";

const version = process.argv.find((arg) => arg.startsWith(VERSION_ARGUMENT))?.slice(VERSION_ARGUMENT.length) ?? "";

/** How many of the page's `onUpdateReady` listeners are attached. */
let updateListeners = 0;

const pluginsBridge: NonNullable<PolarisDesktop["plugins"]> = {
    get: () => ipcRenderer.invoke(CHANNELS.pluginsGet),
    refresh: () => ipcRenderer.invoke(CHANNELS.pluginsRefresh),
    install: (id, accepted, requires) => ipcRenderer.invoke(CHANNELS.pluginsInstall, id, accepted, requires),
    uninstall: (id) => ipcRenderer.invoke(CHANNELS.pluginsUninstall, id),
    setEnabled: (id, enabled) => ipcRenderer.invoke(CHANNELS.pluginsEnable, id, enabled),
    settings: (id) => ipcRenderer.invoke(CHANNELS.pluginsSettings, id),
    setSetting: (id, key, value) => ipcRenderer.invoke(CHANNELS.pluginsSetSetting, id, key, value),
    setAutoUpdate: (id, value) => ipcRenderer.invoke(CHANNELS.pluginsSetAutoUpdate, id, value),
    viewCall: (id, method, params) => ipcRenderer.invoke(CHANNELS.pluginsViewCall, id, method, params),
    official: (id, request) => ipcRenderer.invoke(CHANNELS.pluginsOfficial, id, request),
    runAction: (id, action) => ipcRenderer.invoke(CHANNELS.pluginsAction, id, action),
    profile: (id, request) => ipcRenderer.invoke(CHANNELS.pluginsProfile, id, request),
    actions: (request) => ipcRenderer.invoke(CHANNELS.deviceActions, request),
    discord: (request) => ipcRenderer.invoke(CHANNELS.discord, request),
    onDiscord: (listener) => {
        const heard = (_event: unknown, status: unknown) => listener(status);
        ipcRenderer.on(CHANNELS.discordChanged, heard);
        return () => {
            ipcRenderer.removeListener(CHANNELS.discordChanged, heard);
        };
    },
    onChange: (listener) => {
        const heard = () => listener();
        ipcRenderer.on(CHANNELS.pluginsChanged, heard);
        return () => {
            ipcRenderer.removeListener(CHANNELS.pluginsChanged, heard);
        };
    },
    onOpen: (listener) => {
        const heard = (_event: unknown, id: unknown) => {
            if (typeof id === "string") listener(id);
        };
        ipcRenderer.on(CHANNELS.pluginsOpen, heard);
        return () => {
            ipcRenderer.removeListener(CHANNELS.pluginsOpen, heard);
        };
    },
    live: (id) => ipcRenderer.invoke(CHANNELS.pluginsLiveGet, id),
    programIcons: (names) => ipcRenderer.invoke(CHANNELS.pluginsProgramIcons, names),
    watchLive: (id, on) => ipcRenderer.invoke(CHANNELS.pluginsWatch, id, on),
    onLevels: (listener) => {
        const heard = (_event: unknown, id: unknown, levels: unknown) => {
            if (typeof id === "string") listener(id, levels);
        };
        ipcRenderer.on(CHANNELS.pluginsLevels, heard);
        return () => {
            ipcRenderer.removeListener(CHANNELS.pluginsLevels, heard);
        };
    },
    onFrame: (listener) => {
        const heard = (_event: unknown, id: unknown, png: unknown) => {
            if (typeof id === "string") listener(id, png);
        };
        ipcRenderer.on(CHANNELS.pluginsFrame, heard);
        return () => {
            ipcRenderer.removeListener(CHANNELS.pluginsFrame, heard);
        };
    },
    onLive: (listener) => {
        const heard = (_event: unknown, id: unknown, live: unknown) => {
            if (typeof id === "string") listener(id, live);
        };
        ipcRenderer.on(CHANNELS.pluginsLive, heard);
        return () => {
            ipcRenderer.removeListener(CHANNELS.pluginsLive, heard);
        };
    }
};

const bridge: PolarisDesktop = {
    version,
    platform: process.platform,
    noticeFeatures: process.platform === "darwin" ? ["subtitle", "icon"] : ["icon"],
    notify: (input) => ipcRenderer.invoke(CHANNELS.notify, input),
    closeNotice: (tag) => ipcRenderer.invoke(CHANNELS.closeNotice, tag),
    protectFromCapture: (on) => ipcRenderer.invoke(CHANNELS.protectFromCapture, on),
    signInInBrowser: () => ipcRenderer.invoke(CHANNELS.signInInBrowser),
    keyboardCapture: {
        set: (on) => ipcRenderer.invoke(CHANNELS.keyboardCaptureSet, on),
        onKey: (listener) => {
            const heard = (_event: unknown, key: CapturedKey) => listener(key);
            ipcRenderer.on(CHANNELS.keyboardCaptureKey, heard);
            return () => { ipcRenderer.removeListener(CHANNELS.keyboardCaptureKey, heard); };
        },
        onRelease: (listener) => {
            const heard = () => listener();
            ipcRenderer.on(CHANNELS.keyboardCaptureRelease, heard);
            return () => { ipcRenderer.removeListener(CHANNELS.keyboardCaptureRelease, heard); };
        }
    },
    remoteControl: {
        available: () => ipcRenderer.invoke(CHANNELS.remoteControlAvailable),
        start: (text) => ipcRenderer.invoke(CHANNELS.remoteControlStart, text),
        input: (events) => ipcRenderer.invoke(CHANNELS.remoteControlInput, events),
        stop: () => ipcRenderer.invoke(CHANNELS.remoteControlStop),
        onStopped: (listener) => {
            const heard = (_event: unknown, reason: string) => listener(reason);
            ipcRenderer.on(CHANNELS.remoteControlStopped, heard);
            return () => { ipcRenderer.removeListener(CHANNELS.remoteControlStopped, heard); };
        }
    },
    onNoticeReply: (listener) => {
        const heard = (_event: unknown, reply: NoticeReply) => listener(reply);
        ipcRenderer.on(CHANNELS.noticeReply, heard);
        return () => {
            ipcRenderer.removeListener(CHANNELS.noticeReply, heard);
        };
    },
    onNoticeAction: (listener) => {
        const heard = (_event: unknown, action: NoticeAction) => listener(action);
        ipcRenderer.on(CHANNELS.noticeAction, heard);
        return () => {
            ipcRenderer.removeListener(CHANNELS.noticeAction, heard);
        };
    },
    pickFolder: () => ipcRenderer.invoke(CHANNELS.pickFolder),
    pushLocal: (input) => ipcRenderer.invoke(CHANNELS.pushLocal, input),
    openWindow: (input) => ipcRenderer.invoke(CHANNELS.openWindow, input),
    gameActivity: () => ipcRenderer.invoke(CHANNELS.gameCurrent),
    onGameActivity: (listener) => {
        const heard = (_event: unknown, game: GameActivity | null) => listener(game);
        ipcRenderer.on(CHANNELS.gameActivity, heard);
        return () => {
            ipcRenderer.removeListener(CHANNELS.gameActivity, heard);
        };
    },
    musicActivity: () => ipcRenderer.invoke(CHANNELS.musicCurrent),
    onMusicActivity: (listener) => {
        const heard = (_event: unknown, track: MusicActivity | null) => listener(track);
        ipcRenderer.on(CHANNELS.musicActivity, heard);
        return () => {
            ipcRenderer.removeListener(CHANNELS.musicActivity, heard);
        };
    },
    setCustomGames: (games) => ipcRenderer.invoke(CHANNELS.gameCustom, games),
    runningPrograms: () => ipcRenderer.invoke(CHANNELS.gamePrograms),
    installTool: (input) => ipcRenderer.invoke(CHANNELS.installTool, input),
    installRelease: (input) => ipcRenderer.invoke(CHANNELS.installRelease, input),
    onReleaseInstall: (listener) => {
        const heard = (_event: unknown, progress: ReleaseInstallProgress) => listener(progress);
        ipcRenderer.on(CHANNELS.releaseInstallEvent, heard);
        return () => {
            ipcRenderer.removeListener(CHANNELS.releaseInstallEvent, heard);
        };
    },
    openTvInstall: () => ipcRenderer.invoke(CHANNELS.tvOpen),
    showLauncher: (query) => ipcRenderer.invoke(CHANNELS.launcherShow, query ?? ""),
    tv: {
        state: () => ipcRenderer.invoke(CHANNELS.tvState),
        find: () => ipcRenderer.invoke(CHANNELS.tvFind),
        findUsb: () => ipcRenderer.invoke(CHANNELS.tvFindUsb),
        cancel: () => ipcRenderer.invoke(CHANNELS.tvCancel),
        start: (input) => ipcRenderer.invoke(CHANNELS.tvStart, input),
        onState: (listener) => {
            const heard = (_event: unknown, state: TvInstallState) => listener(state);
            ipcRenderer.on(CHANNELS.tvEvent, heard);
            return () => {
                ipcRenderer.removeListener(CHANNELS.tvEvent, heard);
            };
        }
    },
    defaultBrowser: () => ipcRenderer.invoke(CHANNELS.defaultBrowser),
    systemIdle: () => ipcRenderer.invoke(CHANNELS.systemIdle),
    onWindowShown: (listener) => {
        const heard = (_event: unknown, shown: boolean) => listener(shown === true);
        ipcRenderer.on(CHANNELS.windowShown, heard);
        return () => {
            ipcRenderer.removeListener(CHANNELS.windowShown, heard);
        };
    },
    onNavigate: (listener) => {
        const heard = (_event: unknown, path: unknown) => {
            if (typeof path === "string") listener(path);
        };
        ipcRenderer.on(CHANNELS.navigate, heard);
        void ipcRenderer.invoke(CHANNELS.navigateReady, true);
        return () => {
            ipcRenderer.removeListener(CHANNELS.navigate, heard);
            void ipcRenderer.invoke(CHANNELS.navigateReady, false);
        };
    },
    setCallHotkeys: (input) => ipcRenderer.invoke(CHANNELS.callHotkeys, input),
    onCallHotkey: (listener) => {
        const heard = (_event: unknown, which: CallHotkey) => listener(which);
        ipcRenderer.on(CHANNELS.callHotkey, heard);
        return () => {
            ipcRenderer.removeListener(CHANNELS.callHotkey, heard);
        };
    },
    setVoiceState: (state) => ipcRenderer.invoke(CHANNELS.voiceState, state),
    voiceWidgetPictures: true,
    onVoiceAction: (listener) => {
        const heard = (_event: unknown, action: VoiceAction) => listener(action);
        ipcRenderer.on(CHANNELS.voiceAction, heard);
        return () => {
            ipcRenderer.removeListener(CHANNELS.voiceAction, heard);
        };
    },
    onCallAction: (listener) => {
        const heard = (_event: unknown, action: CallPageAction) => listener(action);
        ipcRenderer.on(CHANNELS.callAction, heard);
        return () => {
            ipcRenderer.removeListener(CHANNELS.callAction, heard);
        };
    },
    openServers: () => ipcRenderer.invoke(CHANNELS.openServers),
    appSettings: {
        get: () => ipcRenderer.invoke(CHANNELS.appSettingsGet),
        set: (change) => ipcRenderer.invoke(CHANNELS.appSettingsSet, change),
        record: (recording) => ipcRenderer.invoke(CHANNELS.appSettingsRecord, recording),
        setShortcut: (press) => ipcRenderer.invoke(CHANNELS.appSettingsShortcut, press),
        clearClipboard: () => ipcRenderer.invoke(CHANNELS.appSettingsClearClipboard),
        relaunch: () => ipcRenderer.invoke(CHANNELS.appSettingsRelaunch),
        manageHosts: () => ipcRenderer.invoke(CHANNELS.appSettingsHosts),
        announce: (features) => ipcRenderer.invoke(CHANNELS.appSettingsAnnounce, features ?? []),
        hosts: {
            list: () => ipcRenderer.invoke(CHANNELS.hostsList),
            check: (address) => ipcRenderer.invoke(CHANNELS.hostsCheck, address),
            add: (address, name) => ipcRenderer.invoke(CHANNELS.hostsAdd, { address, name }),
            switchTo: (origin) => ipcRenderer.invoke(CHANNELS.hostsSwitch, origin),
            edit: (origin, address, name) => ipcRenderer.invoke(CHANNELS.hostsEdit, { origin, address, name }),
            remove: (origin) => ipcRenderer.invoke(CHANNELS.hostsRemove, origin),
            status: (origin) => ipcRenderer.invoke(CHANNELS.hostsStatus, origin),
            link: () => ipcRenderer.invoke(CHANNELS.hostsLink),
            copy: () => ipcRenderer.invoke(CHANNELS.hostsCopy),
            exportFile: () => ipcRenderer.invoke(CHANNELS.hostsExport),
            importFile: () => ipcRenderer.invoke(CHANNELS.hostsOpen),
            importText: (text) => ipcRenderer.invoke(CHANNELS.hostsImport, text)
        },
        resetOverlay: () => ipcRenderer.invoke(CHANNELS.appSettingsResetOverlay),
        setOverlayShortcut: (press) => ipcRenderer.invoke(CHANNELS.appSettingsOverlayShortcut, press),
        setOverlayGame: (key, on) => ipcRenderer.invoke(CHANNELS.appSettingsOverlayGame, { key, on }),
        onChange: (listener) => {
            const heard = () => listener();
            ipcRenderer.on(CHANNELS.appSettingsChanged, heard);
            return () => {
                ipcRenderer.removeListener(CHANNELS.appSettingsChanged, heard);
            };
        },
        onOpen: (listener) => {
            const heard = (_event: unknown, category: unknown) => {
                if (typeof category === "string") listener(category);
            };
            ipcRenderer.on(CHANNELS.appSettingsOpen, heard);
            return () => {
                ipcRenderer.removeListener(CHANNELS.appSettingsOpen, heard);
            };
        }
    },
    plugins: pluginsBridge,
    // The name before the rename, for pages from hosts that predate it. Removable once no supported desktop app or host predates the rename (desktop 0.1.124).
    addons: pluginsBridge,
    openMailDefaults: () => ipcRenderer.invoke(CHANNELS.openMailDefaults),
    setAppBadge: (input) => ipcRenderer.invoke(CHANNELS.appBadge, input),
    setAppIcon: (input) => ipcRenderer.invoke(CHANNELS.appIcon, input),
    shareSources: (input) => ipcRenderer.invoke(CHANNELS.shareSources, input),
    chooseShare: (input) => ipcRenderer.invoke(CHANNELS.chooseShare, input),
    drawOnShare: (stroke) => ipcRenderer.invoke(CHANNELS.drawOnShare, stroke),
    markOnShare: (mark) => ipcRenderer.invoke(CHANNELS.markOnShare, mark),
    canDrawOnShare: () => ipcRenderer.invoke(CHANNELS.canDrawOnShare),
    stopDrawing: () => ipcRenderer.invoke(CHANNELS.stopDrawing),
    updateReady: async () => readUpdateReady(await ipcRenderer.invoke(CHANNELS.updateCurrent)),
    onUpdateReady: (listener) => {
        const heard = (_event: unknown, update: unknown) => listener(readUpdateReady(update));
        ipcRenderer.on(CHANNELS.updateReady, heard);
        // The first listener says this page draws the button, the last one gone
        // that it stopped - so the app knows whether to announce it itself.
        if (updateListeners++ === 0) void ipcRenderer.invoke(CHANNELS.offerUpdate, true);
        let stopped = false;
        return () => {
            if (stopped) return;
            stopped = true;
            ipcRenderer.removeListener(CHANNELS.updateReady, heard);
            if (--updateListeners === 0) void ipcRenderer.invoke(CHANNELS.offerUpdate, false);
        };
    },
    installUpdate: () => ipcRenderer.invoke(CHANNELS.installUpdate),
    relaunched: async () => readRelaunch(await ipcRenderer.invoke(CHANNELS.relaunched)),
    holdCall: async (note) => (await ipcRenderer.invoke(CHANNELS.holdCall, note)) === true,
    holdGameKeys: async (playing) => (await ipcRenderer.invoke(CHANNELS.holdGameKeys, playing)) === true,
    checkForUpdates: async () => readUpdateCheck(await ipcRenderer.invoke(CHANNELS.checkUpdates)),
    reportBusy: async (busy) => {
        await ipcRenderer.invoke(CHANNELS.reportBusy, busy);
    },
    remoteDesktop: {
        probe: (target) => ipcRenderer.invoke(CHANNELS.remoteDesktopProbe, target),
        open: (target) => ipcRenderer.invoke(CHANNELS.remoteDesktopOpen, target)
    },
    receiptPrinters: {
        list: () => ipcRenderer.invoke(CHANNELS.receiptPrintersList),
        raw: (printer, base64) => ipcRenderer.invoke(CHANNELS.receiptPrintersRaw, printer, base64),
        page: (printer, html) => ipcRenderer.invoke(CHANNELS.receiptPrintersPage, printer, html)
    },
    keyWrap: {
        seal: (data) => ipcRenderer.invoke(CHANNELS.keyWrapSeal, data),
        open: (sealed) => ipcRenderer.invoke(CHANNELS.keyWrapOpen, sealed)
    },
    vpn: {
        deviceName: () => ipcRenderer.invoke(CHANNELS.vpnDeviceName),
        key: () => ipcRenderer.invoke(CHANNELS.vpnKey),
        up: (input) => ipcRenderer.invoke(CHANNELS.vpnUp, input),
        down: () => ipcRenderer.invoke(CHANNELS.vpnDown),
        status: () => ipcRenderer.invoke(CHANNELS.vpnStatus),
        joinNetwork: (input) => ipcRenderer.invoke(CHANNELS.vpnJoin, input)
    },
    editing: {
        // The checker runs in this process, so a word is answered without a
        // round trip to the main one; a checker that is off says "fine".
        spelling: (word) => {
            if (typeof word !== "string" || word.length === 0 || word.length > 64) return { misspelled: false, suggestions: [] };
            try {
                const misspelled = webFrame.isWordMisspelled(word);
                return { misspelled, suggestions: misspelled ? webFrame.getWordSuggestions(word).slice(0, 5) : [] };
            } catch {
                return { misspelled: false, suggestions: [] };
            }
        },
        addToDictionary: (word) => ipcRenderer.invoke(CHANNELS.editAddWord, word),
        readClipboard: () => ipcRenderer.invoke(CHANNELS.editReadClipboard),
        writeClipboard: (text) => ipcRenderer.invoke(CHANNELS.editWriteClipboard, text),
        copyImageAt: (x, y) => ipcRenderer.invoke(CHANNELS.editCopyImage, x, y),
        saveImage: (url) => ipcRenderer.invoke(CHANNELS.editSaveImage, url)
    },
    computer: {
        state: () => ipcRenderer.invoke(CHANNELS.computerState),
        pair: (code) => ipcRenderer.invoke(CHANNELS.computerPair, code),
        forget: () => ipcRenderer.invoke(CHANNELS.computerForget),
        prepare: () => ipcRenderer.invoke(CHANNELS.computerPrepare),
        folders: () => ipcRenderer.invoke(CHANNELS.computerFolders),
        pickFolder: () => ipcRenderer.invoke(CHANNELS.computerPickFolder),
        removeFolder: (folder) => ipcRenderer.invoke(CHANNELS.computerRemoveFolder, folder),
        openAccess: () => ipcRenderer.invoke(CHANNELS.computerOpenAccess),
        toggleBar: () => ipcRenderer.invoke(CHANNELS.computerToggleBar),
        takeWindow: () => ipcRenderer.invoke(CHANNELS.computerTakeWindow),
        onWindowReady: (listener) => {
            const heard = () => listener();
            ipcRenderer.on(CHANNELS.computerWindowReady, heard);
            return () => ipcRenderer.removeListener(CHANNELS.computerWindowReady, heard);
        },
        barSize: (expanded) => ipcRenderer.invoke(CHANNELS.computerBarSize, expanded),
        glance: (image) => ipcRenderer.invoke(CHANNELS.computerGlance, image),
        onState: (listener) => {
            const heard = (_event: unknown, state: ComputerState) => listener(state);
            ipcRenderer.on(CHANNELS.computerEvent, heard);
            return () => ipcRenderer.removeListener(CHANNELS.computerEvent, heard);
        }
    }
};

contextBridge.exposeInMainWorld("polarisDesktop", bridge);

followTitleBarColors((colors) => void ipcRenderer.invoke(CHANNELS.titleBarColors, colors));
reportTextSize((raw) => void ipcRenderer.invoke(CHANNELS.textSizeSeen, raw));
markSoftwareCompositing(process.argv);
followSoftwareCompositing((heard) => ipcRenderer.on(CHANNELS.softwareCompositing, (_event, value: unknown) => heard(value)));
watchPagePerformance((report) => ipcRenderer.send(CHANNELS.perfReport, report), {
    expose: (name, api) => contextBridge.exposeInMainWorld(name, api),
    run: (source) => webFrame.executeJavaScript(source)
});
holdOutsideLinks((url) => ipcRenderer.invoke(CHANNELS.openOutside, url));
ipcRenderer.on(CHANNELS.linkNotice, (_event, raw: unknown) => {
    const words = readLinkNotice(raw);
    if (words) showLinkNotice(words, async (text) => (await ipcRenderer.invoke(CHANNELS.editWriteClipboard, text)) === true);
});
checkPageCode((files, build) => ipcRenderer.invoke(CHANNELS.integrityCheck, files, build));
