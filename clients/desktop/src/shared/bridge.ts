/**
 * The two bridges this app puts into its pages, and the channels behind them.
 *
 * `window.polarisDesktop` is what the dashboard sees when it runs inside this
 * app (its detection is `dashboard/apps/web/src/lib/desktop-bridge.ts`, which
 * keeps its own copy of this shape - the two projects share no code). Everything
 * on it is a request the main process checks again: the page is the dashboard,
 * but the dashboard renders text other people wrote.
 *
 * `window.polarisLocal` is for the few pages this app draws itself - the first
 * run's address form, the API key form and the push window.
 *
 * Failures come back as values rather than as thrown errors: an error thrown
 * across IPC arrives wrapped in "Error invoking remote method", which is not a
 * sentence anybody should be shown.
 */

import type { ManageOutcome, ManageRequest, RecoveryAction, RecoveryState } from "@/main/manage-requests";
import type { AppKeyPress, AppSettingChange } from "@polaris/core/app-settings";
import type { MarkInput, StrokeInput } from "./annotate";
import type { ServerRow } from "./servers";
import type { CapturedKey } from "./keyboard-capture";
import type { OpenResult, ProbeResult, RemoteDesktopTarget } from "./remote-desktop";
import type { HostPageOutcome, LocalSettingsState } from "./settings-route";
import type { InstallRequest, InstallResult } from "./install-tools";
import type { ReleaseInstallProgress, ReleaseInstallRequest, ReleaseInstallResult } from "./release-install";
import type { Relaunch } from "./relaunch";
import type { UpdateReady } from "./update-ready";
import type { UpdateCheck } from "./update-check";
import type { CallHotkey, CallHotkeysInput, CallHotkeysResult } from "./call-hotkeys";
import type { CallPageAction, VoiceAction, VoiceState, WidgetLook, WidgetView } from "./voice-widget";
import type { PlaceReport } from "./overlay-layout";
import type { SearchEngine } from "./launcher";
import type { ClipboardKeep } from "./clipboard-store";

export type Outcome = { readonly ok: true; } | { readonly ok: false; readonly error: string; };

/** What taking in a list of hosts did. An error of null means it was canceled. */
export type HostImport =
    | { readonly ok: true; readonly added: number; readonly named: number; readonly skipped: number; }
    | { readonly ok: false; readonly error: string | null; };

/** What the live check found about a typed address: whether it is a Polaris
 *  that can be opened, and the line to show. Null when it was canceled by a
 *  newer address. */
export type AddressCheck = { readonly ok: boolean; readonly message: string | null; };

/** How a listed host answered just now: a Polaris that opens, not one, or not asked
 *  because this computer has no network. */
export type HostStatus = "online" | "offline" | "unknown";

/** What Settings > This app > Hosts reads: every host kept, and why the one in use
 *  could not be opened, when it could not. */
export interface HostsSnapshot {
    readonly servers: readonly ServerRow[];
    readonly error: string | null;
}

/** What a page that draws the settings can say it draws besides them. */
export const SETTINGS_FEATURES = ["hosts"] as const;

export type SettingsFeature = (typeof SETTINGS_FEATURES)[number];

export interface NoticeInput {
    readonly title: string;
    /** Where it was said - the conversation, "Mail" - drawn under the title on
     *  macOS and beside it elsewhere. Ignored by an app older than it. */
    readonly subtitle?: string;
    readonly body?: string;
    /** A path on the Polaris to a PNG or JPEG for the notice's picture: the
     *  sender's face. The app's mark when absent or unreadable. */
    readonly icon?: string;
    /** A field on the notice to answer in, with this placeholder: a message
     *  answered where it arrived. The answer comes back through
     *  `onNoticeReply`. */
    readonly reply?: { readonly placeholder: string; };
    /** Buttons on the notice, by id: "Mark as read". A press comes back through
     *  `onNoticeAction` with the id. */
    readonly actions?: readonly NoticeButton[];
    /** Notices sharing a tag replace each other. */
    readonly tag: string;
    /** A path on the Polaris to open when the notice is pressed. */
    readonly href?: string;
    /** Stays until it is dealt with, where the system allows it. */
    readonly insistent?: boolean;
    /**
     * Whether the notice makes a sound of its own.
     *
     * Off by default: the page chimes for what it announces, and one event with
     * two sounds is worse than either. A call asks for it, because a call is
     * announced out here precisely when the window is not the thing in front of
     * somebody - and a window nobody is looking at is one whose audio may be
     * suspended, so the page's own ring is a sound nobody hears.
     */
    readonly sound?: boolean;
}

export type NoticeFeature = "subtitle" | "icon";

export type PickedFolder =
    | { readonly ok: true; readonly name: string; readonly files: number; readonly zip: Uint8Array; }
    | { readonly ok: false; readonly error: string; }
    | null;

export interface KeyboardCaptureBridge {
    /** Ask for the capture (`true`) or end it. Answers whether this system can. */
    set(on: boolean): Promise<boolean>;
    /** A key taken from the system, to send to the remote computer. */
    onKey(listener: (key: CapturedKey) => void): () => void;
    /** Ctrl+Alt+Home, or the capture ended on its own. */
    onRelease(listener: () => void): () => void;
}

/** Somebody in a call controlling this computer, once its owner allowed it (`main/remote-control.ts`). */
export interface RemoteControlBridge {
    /** Whether this computer can be controlled now: Windows, and a whole screen is being shared. */
    available(): Promise<boolean>;
    /** Start control: the indicator's text in the page's language. False when it cannot. */
    start(text: { title: string; stop: string; hotkey: string }): Promise<boolean>;
    /** Type a batch of the controller's input. False when control is not on. */
    input(events: readonly unknown[]): Promise<boolean>;
    stop(): Promise<boolean>;
    /** Control ended here: Stop, the key, the share ending. Answers the way to stop listening. */
    onStopped(listener: (reason: string) => void): () => void;
}

export interface PolarisDesktop {
    /** This app's version. */
    readonly version: string;
    readonly platform: string;
    /** What this app's notices draw beyond a title and a body. Absent from an
     *  app older than it, which then draws neither, so the page keeps the words
     *  in the title itself. */
    readonly noticeFeatures?: readonly NoticeFeature[];
    /** Show a notice drawn by the operating system. Resolves false when it cannot. */
    notify(input: NoticeInput): Promise<boolean>;
    /** Take back the notice with this tag. */
    closeNotice(tag: string): Promise<void>;
    /** Keep this window out of screenshots and recordings while `on`, where the
     *  system allows it: a view-once file is on screen. */
    protectFromCapture(on: boolean): Promise<void>;
    /** Finish signing in in the system browser (`main/browser-sign-in`). */
    signInInBrowser(): Promise<boolean>;
    /** Take the system shortcuts (Windows key, Alt+Tab, Alt+F4, Print Screen)
     *  away from the system while this window is in front, for a remote desktop
     *  session. Absent on builds before it; `set` answers false where the
     *  system does not allow it. */
    readonly keyboardCapture?: KeyboardCaptureBridge;
    /** Control of this computer from a call. Absent on builds before it. */
    readonly remoteControl?: RemoteControlBridge;
    /** Hear what is written in a notice's answer field. Answers the way to stop. */
    onNoticeReply(listener: (reply: NoticeReply) => void): () => void;
    /** Hear a press on one of a notice's buttons. Answers the way to stop. */
    onNoticeAction(listener: (action: NoticeAction) => void): () => void;
    /** A folder picked with the system's own dialog, zipped for "Upload a folder".
     *  Null when the dialog was dismissed. */
    pickFolder(): Promise<PickedFolder>;
    /** Build a service here with this computer's Docker and deploy the image. */
    pushLocal(input: { readonly serviceId: string; readonly name: string; readonly href?: string; }): Promise<Outcome>;
    /** Open a path of the Polaris in a window of its own - a service's logs. */
    openWindow(input: { readonly path: string; readonly title: string; }): Promise<Outcome>;
    /** The game running on this computer now, and whether this window is the one
     *  that reports it - only the main window does, so two windows open on the
     *  Polaris do not both tell it. */
    gameActivity(): Promise<{ readonly game: GameActivity | null; readonly reporter: boolean; }>;
    /** Hear the game start, stop, and - every minute while it runs - that it is
     *  still running. Only the main window hears it. Answers the way to stop. */
    onGameActivity(listener: (game: GameActivity | null) => void): () => void;
    /** The song the Spotify app on this computer is playing now, read from the
     *  computer rather than a linked account, and whether this window is the one
     *  that reports it. */
    musicActivity(): Promise<{ readonly track: MusicActivity | null; readonly reporter: boolean; }>;
    /** Hear the song start, stop or pause, and - every minute while it plays -
     *  that it still plays. Only the main window hears it. Answers the way to stop. */
    onMusicActivity(listener: (track: MusicActivity | null) => void): () => void;
    /** The programs somebody added as games in the dashboard. */
    setCustomGames(games: readonly CustomGameInput[]): Promise<boolean>;
    /** The names of the programs running now, for picking one to add as a game.
     *  Only ever handed to the page that asked, on a press. */
    runningPrograms(): Promise<readonly string[]>;
    /** Install a tool on this computer, after the app has asked in a dialog of
     *  its own. A canceled confirmation is a failure with no sentence. */
    installTool(input: InstallRequest): Promise<InstallResult>;
    /** Download a file from one of Polaris's own releases, check it and start
     *  it (`release-install.ts`). Absent from an app older than it: the page
     *  feature-detects it and shows the browser's install guide instead. */
    installRelease?(input: ReleaseInstallRequest): Promise<ReleaseInstallResult>;
    /** Hear where an `installRelease` asked from this page has got to. Answers the way to stop. */
    onReleaseInstall?(listener: (progress: ReleaseInstallProgress) => void): () => void;
    /** Opens the window that installs Polaris TV on a set on this network. */
    openTvInstall(): Promise<boolean>;
    /** Brings up the launcher (the Alt+Space window) with `query` typed in it.
     *  False when the launcher is switched off, so the page opens its own search. */
    showLauncher(query?: string): Promise<boolean>;
    /** The same install, driven from a dialog on the page instead of a window. */
    readonly tv: TvInstallBridge;
    /** The system's default browser, by a name of ours, or null. */
    defaultBrowser(): Promise<string | null>;
    /** Whether somebody is at this computer: `idle` once nothing has been
     *  typed or moved for a couple of minutes, `locked` behind the lock
     *  screen. The dashboard lets a browser elsewhere make the sounds while
     *  nobody is here. */
    systemIdle(): Promise<SystemIdle>;
    /** Hear this window minimized or sent to the tray (false) and brought back
     *  (true). Background throttling is off so a call survives behind a game,
     *  which keeps the page's visibility "visible" while minimized; this is how
     *  it knows nobody can see it. Answers the way to stop. */
    onWindowShown(listener: (shown: boolean) => void): () => void;
    /** Take the paths the app's search, notices and links open in this window,
     *  so they move through the page's own router and a call on it stays up.
     *  Until a page takes them the app loads the address over it. Answers the
     *  way to stop. */
    onNavigate(listener: (path: string) => void): () => void;
    /** Hold a call's mute and deafen keys system-wide, so they work with
     *  another program in front; null lets them go. Says which controls the
     *  system gave, so the page keeps listening itself for any it did not. */
    setCallHotkeys(input: CallHotkeysInput): Promise<CallHotkeysResult>;
    /** Hear one of those keys pressed. Answers the way to stop. */
    onCallHotkey(listener: (which: CallHotkey) => void): () => void;
    /** Who is in the call and who is speaking, for the voice widget; null once
     *  the call ends. Whether the app took it. */
    setVoiceState(state: VoiceState): Promise<boolean>;
    /** Whether the voice widget draws the faces a person's `picture` names. A
     *  page sends `picture` only to an app that says so: an older one refuses
     *  the whole state over a field it does not know. */
    readonly voiceWidgetPictures: true;
    /** Hear a press on the voice widget's buttons. Answers the way to stop. */
    onVoiceAction(listener: (action: VoiceAction) => void): () => void;
    /** Hear a device plugin's camera or screen button, for the page holding the call. Answers the way to stop. */
    onCallAction(listener: (action: CallPageAction) => void): () => void;
    /** Open the app's window for adding and switching servers. */
    openServers(): Promise<void>;
    /**
     * The settings this app keeps on the computer, for the host's own Settings
     * to draw (`@polaris/core/app-settings`). Every answer is read through that
     * module's schema on the page's side; every input through it here.
     */
    appSettings: {
        /** Every value and the facts beside them (`AppSettingsSnapshot`). */
        get(): Promise<unknown>;
        /** Change one; answers the snapshot after it, or null when refused. */
        set(change: AppSettingChange): Promise<unknown>;
        /** Start (true) or stop (false) taking a press as the launcher's key. */
        record(recording: boolean): Promise<void>;
        /** The press that becomes the launcher's key; answers the snapshot after it. */
        setShortcut(press: AppKeyPress): Promise<unknown>;
        /** Delete every copy the clipboard history kept. */
        clearClipboard(): Promise<void>;
        /** Start the app again, for a setting that applies then. */
        relaunch(): Promise<void>;
        /** Open where the hosts are managed: this page's Hosts when it said it draws
         *  them (`announce(["hosts"])`), else the app's hosts window, saying why. */
        manageHosts(): Promise<void>;
        /** Say this page draws the settings, so the tray and menus open them here,
         *  and which of `SETTINGS_FEATURES` it draws as well. */
        announce(features?: readonly SettingsFeature[]): Promise<void>;
        /**
         * The hosts this app keeps, managed from Settings > This app > Hosts. Every
         * address is checked here against the same schema and probe as the hosts
         * window, and every answer is the app's own.
         */
        hosts: {
            list(): Promise<HostsSnapshot | null>;
            /** Whether a typed address is a Polaris, asked while it is typed. */
            check(address: string): Promise<AddressCheck>;
            /** Keep a host, after checking it is a Polaris; the windows stay where they are. */
            add(address: string, name: string): Promise<Outcome>;
            /** Open a listed host in the windows; it becomes the one the app starts on. */
            switchTo(origin: string): Promise<Outcome>;
            /** Change a listed host's address and name together. */
            edit(origin: string, address: string, name: string): Promise<Outcome>;
            /** Take a host off the list; removing the one in use closes its windows. */
            remove(origin: string): Promise<Outcome>;
            status(origin: string): Promise<HostStatus>;
            /** The list as a `polaris://hosts` link, for a QR another device scans. */
            link(): Promise<string>;
            /** Put the list on the clipboard as a code. */
            copy(): Promise<{ readonly ok: boolean; readonly count: number; }>;
            /** Write the list to a file somebody picks. */
            exportFile(): Promise<HostImport>;
            /** Take in a list from a file somebody picks. */
            importFile(): Promise<HostImport>;
            /** Take in a list from a pasted or scanned code. */
            importText(text: string): Promise<HostImport>;
        };
        /** Put the voice widget back as it first came (look, corner, widgets);
         *  answers the snapshot after it. Absent in apps that predate it. */
        resetOverlay?(): Promise<unknown>;
        /** Take the next key press as the overlay's lock key; null puts back
         *  the default keys. Answers the snapshot. Absent in older apps. */
        setOverlayShortcut?(press: unknown | null): Promise<unknown>;
        /** Turn the overlay on or off for one game. Answers the snapshot. Absent in older apps. */
        setOverlayGame?(key: string, on: boolean): Promise<unknown>;
        /** Hear that a value changed anywhere. Answers the way to stop. */
        onChange(listener: () => void): () => void;
        /** Hear the app asking to show a category. Answers the way to stop. */
        onOpen(listener: (category: string) => void): () => void;
    };
    /**
     * Device plugins on this computer (`main/plugins`), for the host's Settings
     * to draw its store and each plugin's page. Answers are read through
     * `@polaris/core/device-plugins` on the page's side; absent in apps that
     * predate them.
     */
    plugins?: {
        /** The catalog, what is installed and how each one runs (`PluginsSnapshot`). */
        get(): Promise<unknown>;
        /** Fetch the catalog now. */
        refresh(): Promise<void>;
        /** Install or update; `accepted` must hold every permission the plugin asks for. */
        /** `requires`: the keys of what the consent listed to set up (the manifest's `requires`). */
        install(id: string, accepted: readonly string[], requires?: readonly string[]): Promise<unknown>;
        uninstall(id: string): Promise<boolean>;
        setEnabled(id: string, enabled: boolean): Promise<boolean>;
        /** Its settings as stored, every one present, or null when it is not installed. */
        settings(id: string): Promise<unknown>;
        /** Change one; answers every value after it, or null when refused. */
        setSetting(id: string, key: string, value: unknown): Promise<unknown>;
        /** Whether updates go in by themselves: for one plugin (`id`), or for all (`id` null); null on one follows all. */
        setAutoUpdate(id: string | null, value: boolean | null): Promise<boolean>;
        /** A call from the plugin's view, relayed by the page holding its frame: `{ ok, value }` or `{ ok: false, error }`. */
        viewCall(id: string, method: string, params: unknown): Promise<unknown>;
        /** Hear that anything changed (progress, a crash, an install). Answers the way to stop. */
        onChange(listener: () => void): () => void;
        /** Hear the app asking to show a plugin (its "found" notice was clicked). Answers the way to stop. */
        onOpen(listener: (id: string) => void): () => void;
        /** A running plugin's newest live values (`{ knobs }`), or null. Absent from an app older than them. */
        live?(id: string): Promise<unknown>;
        /** Each named program's icon (a PNG data URL) by its name, for the ones running now that have one. Absent from an app older than them. */
        programIcons?(names: readonly string[]): Promise<unknown>;
        /** Called with a plugin's id and its live values each time they change. Absent from an app older than them. */
        onLive?(listener: (id: string, live: unknown) => void): () => void;
        /** Whether this page watches a plugin's live values now (open and seen): its channels are metered only meanwhile. Absent from an app older than them. */
        watchLive?(id: string, on: boolean): Promise<boolean>;
        /** Called with a plugin's id and each channel's level (0-100 or null) while it is watched. Absent from an app older than them. */
        onLevels?(listener: (id: string, levels: unknown) => void): () => void;
        /** Called with a plugin's id and its device's screen as the device shows it (a PNG data URL, or null) while it is watched. Absent from an app older than it. */
        onFrame?(listener: (id: string, png: unknown) => void): () => void;
        /**
         * The device's official software on this computer, for the install
         * dialog and the plugin's page: `{ kind: "look" }`, `{ kind: "choose",
         * choice, accepted }` (carries the choice out, then installs),
         * `{ kind: "restore" }` and `{ kind: "launch" }`. Answers null for an
         * plugin with no official software the app knows of.
         */
        official(id: string, request: unknown): Promise<unknown>;
        /** Run one of an installed plugin's `actions` (the snapshot lists them). False when it is not offered or did not go through. */
        runAction(id: string, action: string): Promise<boolean>;
        /**
         * Create, rename, delete, set the rules of, or pick one of a plugin's
         * profiles (`pluginProfileRequestSchema`): `{ ok, id }` or `{ ok: false, error }`.
         * Absent from an app older than profiles.
         */
        profile?(id: string, request: unknown): Promise<unknown>;
        /**
         * The custom actions a device button can run (`deviceActionRequestSchema`):
         * `{ ok, value }` or `{ ok: false, error }`. Absent from an app older than them.
         */
        actions?(request: unknown): Promise<unknown>;
        /**
         * Discord through its local RPC (`discordRequestSchema` in shared/discord.ts):
         * the connection's status, Connect and Disconnect, its voice channels and
         * soundboard sounds, and running one action. Absent from an app older than it.
         */
        discord?(request: unknown): Promise<unknown>;
        /** Hears the Discord connection's status each time it changes; answers the unsubscribe. */
        onDiscord?(listener: (status: unknown) => void): () => void;
    };
    /** @deprecated `plugins` by its name before the rename, the same object, for hosts that predate it. Removable once no supported desktop app or host predates the rename (desktop 0.1.124). */
    addons?: PolarisDesktop["plugins"];
    /** Open Windows' Default apps at Polaris, where it can be picked for mailto
     *  links. False where there is no such screen to open (macOS, Linux). */
    openMailDefaults(): Promise<boolean>;
    /** Show what is waiting on the app's own icon - the taskbar button, the
     *  Dock - the way a browser shows it on the tab's icon. */
    setAppBadge(input: {
        readonly label: string | null;
        readonly dot: boolean;
        readonly count: number;
        readonly overlay: string | null;
    }): Promise<boolean>;
    /** The app's icon dressed for the season: a PNG data URL the page drew, or
     *  null for the icon the app ships with. */
    setAppIcon(input: {
        readonly png: string | null;
        /** Which host is reporting, its calendar (null with seasons off) and the
         *  dressed marks it may need by season: the app settles every host's
         *  report by one rule. A page from before that sends `{ png }` alone. */
        readonly host?: string;
        readonly calendar?: unknown;
        readonly icons?: Readonly<Record<string, string>>;
    }): Promise<boolean>;
    /** The screens and windows to share, each with a small picture, for the
     *  page's own picker. Null where the system's picker is the one to use.
     *  `thumbnails: false` answers faster, with names only. */
    shareSources(input?: { readonly thumbnails?: boolean; readonly kind?: "screen" | "window"; }): Promise<ShareSources | null>;
    /** What the page's picker chose, for the `getDisplayMedia` that follows. */
    chooseShare(input: { readonly id: string; readonly sound: boolean; }): Promise<boolean>;
    /** Draw a stroke somebody made on this computer's share over the shared
     *  display, or over the shared window on Windows. False when there is
     *  nothing to draw on: a window share elsewhere, or a share this app did
     *  not pick. */
    drawOnShare(stroke: StrokeInput): Promise<boolean>;
    /** `drawOnShare` with the name of whoever drew it, shown beside their
     *  pen on the sharer's screen. */
    markOnShare(mark: MarkInput): Promise<boolean>;
    /** Whether the share going out now is one `drawOnShare` can draw on. */
    canDrawOnShare(): Promise<boolean>;
    /** Take the drawing off the display: the share ended. */
    stopDrawing(): Promise<void>;
    /** The update of this app that is installed and waits for a restart, or
     *  null. */
    updateReady(): Promise<UpdateReady>;
    /** Hear an update become ready (or stop being). Answers the way to stop.
     *  Listening is how a page says it draws the restart button; while none of
     *  the focused window's listeners are left the app announces the update
     *  with a notice of its own. */
    onUpdateReady(listener: (update: UpdateReady) => void): () => void;
    /** Restart into the waiting update. */
    installUpdate(): Promise<Outcome>;
    /** Why this run of the app began: the app restarted itself into an update
     *  or because a restart it offered was pressed, with the note this page
     *  held of its call then (once), or null. Newer than `installUpdate`: a
     *  page feature-detects it, with `holdCall`. */
    relaunched?(): Promise<Relaunch>;
    /** The page's own note of the call it is on now, or null for none: handed
     *  back by `relaunched` after a restart the app makes, never otherwise. */
    holdCall?(note: string | null): Promise<boolean>;
    /** Ask for a newer version of this app now and say what was found. Newer
     *  than `installUpdate`: a page feature-detects it. */
    checkForUpdates?(): Promise<UpdateCheck>;
    /** The page has work a restart would lose (an upload, an unsaved draft),
     *  or no longer does: an update never applies on its own meanwhile.
     *  Forgotten when the page is replaced. Absent from older apps. */
    reportBusy?(busy: boolean): Promise<void>;
    /** The operating system's key store for the chat account key's device
     *  lock: one base64url envelope in, one sealed value out, bound to this
     *  server; null for anything it cannot do. Absent from older apps, whose
     *  page then keeps the lock in IndexedDB as a browser does. */
    /** Printers installed on this computer, for Polaris Hospitality's tickets:
     *  raw command bytes (base64) to the print queue, or a page for the
     *  printer's driver, with no dialog. Absent from older apps. */
    readonly receiptPrinters?: {
        list(): Promise<{ name: string; isDefault: boolean }[]>;
        raw(printer: string, base64: string): Promise<{ ok: boolean; error?: string }>;
        page(printer: string, html: string): Promise<{ ok: boolean; error?: string }>;
    };
    /** A remote desktop dialed from this computer, through the person's own
     *  network, when the Polaris server cannot reach it. Absent from older apps. */
    readonly remoteDesktop?: {
        probe(target: RemoteDesktopTarget): Promise<ProbeResult>;
        open(target: RemoteDesktopTarget): Promise<OpenResult>;
    };
    readonly keyWrap?: {
        seal(data: string): Promise<string | null>;
        open(sealed: string): Promise<string | null>;
    };
    /** This computer's VPN. A refusal's `error` is a word, for the page to say. */
    readonly vpn: {
        deviceName(): Promise<string>;
        /** The public half of a key the service holds; null without a service. */
        key(): Promise<string | null>;
        up(input: VpnConnection): Promise<Outcome>;
        down(): Promise<Outcome>;
        status(): Promise<{ readonly nodeId: string | null }>;
        joinNetwork(input: { readonly server: string; readonly key: string }): Promise<Outcome>;
    };
    /** This computer as a runner for Polar Code sessions and the Claude
     *  subscription chat. Absent on a desktop that predates it. */
    readonly computer?: ComputerBridge;
    /** What Polaris's own right-click menu needs from this app: the spelling
     *  checker, the clipboard and the picture under the pointer. */
    readonly editing?: EditingBridge;
}

/** Where this computer's runner stands. `preparing` is the tool being
 *  installed now, or the failure that stopped it (`code`). */
export interface ComputerState {
    readonly paired: boolean;
    readonly state: "connecting" | "online" | "offline" | "unpaired" | "outdated" | "replaced" | "stopped";
    readonly preparing: {
        readonly tool: string;
        readonly step: "download" | "verify" | "install" | "ready" | "failed";
        readonly received?: number;
        readonly total?: number;
        readonly code?: "offline" | "checksum" | "disk" | "unsupported" | "blocked" | "install";
    } | null;    /** This computer's id on the Polaris open here, once paired. Absent on an older app. */
    readonly runnerId?: string;
}

export type ComputerPairOutcome = { readonly ok: true } | { readonly ok: false; readonly reason: "code" | "offline" | "storage" | "limited" | "refused" };

export interface ComputerBridge {
    state(): Promise<ComputerState>;
    /** Pair with a code from Your computers, for the Polaris open here. */
    pair(code: string): Promise<ComputerPairOutcome>;
    forget(): Promise<boolean>;
    /** Prepare the tools now (Try again). */
    prepare(): Promise<boolean>;
    onState(listener: (state: ComputerState) => void): () => void;
    /** The folders a session on this computer may work in. Absent on an
     *  older app. */
    folders?(): Promise<readonly string[]>;
    /** Choose one more in the native dialog; null when the person cancels. */
    pickFolder?(): Promise<ComputerFolderPick>;
    removeFolder?(folder: string): Promise<readonly string[] | null>;
}

export type ComputerFolderPick =
    | { readonly ok: true; readonly folder: string; readonly folders: readonly string[] }
    | { readonly ok: false; readonly reason: "refused" | "storage" }
    | null;

/** What the tunnel needs, as Polaris answered it. */
export interface VpnConnection {
    readonly nodeId: string;
    readonly address: string;
    readonly dns: readonly string[];
    readonly nodePublicKey: string;
    readonly endpoint: string;
    readonly port: number;
    /** A VPN from elsewhere: its own keys and what it carries. */
    readonly own?: {
        readonly privateKey: string;
        readonly presharedKey: string | null;
        readonly moreAddresses: readonly string[];
        readonly allowedIps: readonly string[];
        readonly mtu: number | null;
    };
}

/** A screen or a window that can be shared. */
export interface ShareSource {
    readonly id: string;
    readonly name: string;
    readonly kind: "screen" | "window";
    /** A JPEG data URL, or null when the system gave no picture. */
    readonly thumbnail: string | null;
    /** The program's icon as a PNG data URL, for a window. */
    readonly icon: string | null;
}

export interface ShareSources {
    readonly sources: readonly ShareSource[];
    /** Whether this computer's sound can go with a share. */
    readonly sound: boolean;
}

/** A game running on this computer, as the dashboard is told it. */
export interface GameActivity {
    /** The program, lowercased, without its folder. */
    readonly key: string;
    readonly name: string;
    /** When this app first saw it, as an ISO moment. */
    readonly startedAt: string;
    /** The store's id for it (`steam:252950`), when it runs from a store game's
     *  folder. The dashboard finds the store's own art by it; no picture is sent. */
    readonly store?: string;
    /** The other games running at the same moment, best first; the dashboard picks among them. */
    readonly also?: readonly { readonly key: string; readonly name: string; readonly store?: string }[];
}

/** The song the Spotify app on this computer is playing, as the dashboard is
 *  told it. Only what the computer could read: a window title has no album. */
export interface MusicActivity {
    readonly title: string;
    readonly artist: string;
    readonly album?: string;
    /** How far into the song, when the app says. */
    readonly positionMs?: number;
    readonly durationMs?: number;
    readonly app: "spotify";
}

/** A program somebody said is a game. */
export interface CustomGameInput {
    readonly executable: string;
    readonly name: string;
}

/** Where a push is. */
export type PushPhase = "ready" | "checking" | "building" | "saving" | "sending" | "deploying" | "done" | "failed" | "cancelled";

export interface PushState {
    readonly service: string;
    readonly server: string;
    readonly folder: string;
    readonly platform: string;
    readonly phase: PushPhase;
}

export type PushEvent =
    | { readonly kind: "state"; readonly state: PushState; }
    | { readonly kind: "line"; readonly text: string; }
    | { readonly kind: "progress"; readonly sent: number; readonly total: number; }
    | { readonly kind: "result"; readonly ok: boolean; readonly message: string; };

/** The program's own settings, as the settings window shows them. */
export interface Preferences {
    readonly openAtLogin: boolean;
    /** The choice kept, which is the one the next start uses. */
    readonly hardwareAcceleration: boolean;
    /** True when the kept choice differs from the one this run started with. */
    readonly restartPending: boolean;
    /** Closing the window keeps Polaris running in the tray. */
    readonly minimizeToTray: boolean;
    /** Opened with the computer, it starts in the tray. */
    readonly startMinimized: boolean;
    /** The call's people over every window while a call is on. */
    readonly voiceWidget: boolean;
    /** That widget only while a game is running. */
    readonly voiceWidgetGameOnly: boolean;
    /** Mute, deafen and leave on the widget. */
    readonly overlayQuickActions: boolean;
    /** Those buttons stay and take clicks while the widget is locked. */
    readonly overlayClickable: boolean;
    /** How the widget looks. */
    readonly voiceWidgetLook: WidgetLook;
    /** The launcher opens with its key from anywhere. */
    readonly launcher: boolean;
    /** The launcher keeps what was copied. */
    readonly launcherClipboard: boolean;
    /** The launcher's key is let go while a game or anything full screen is in front. */
    readonly launcherGameMode: boolean;
    /** How long it keeps a copy. */
    readonly launcherClipboardKeep: ClipboardKeep;
    /** Whether the copies outlive a restart (the system has a key store), or stay in memory. */
    readonly launcherClipboardPersists: boolean;
    /** Where a web search from the launcher goes. */
    readonly launcherEngine: SearchEngine;
    /** A newer version installs itself: at launch, and once the app is left alone. */
    readonly updateAutomatically: boolean;
    readonly version: string;
}

/** The launcher's key as the settings show it. */
export interface LauncherStatus {
    readonly enabled: boolean;
    /** As a person reads it: `Alt+Space`, `Cmd+K`. */
    readonly key: string;
    /** Whether the system gave it to Polaris. */
    readonly held: boolean;
    /** What to say when it did not, naming who likely holds it; else null. */
    readonly problem: string | null;
    /** Other launchers found on this computer. */
    readonly others: readonly string[];
}

/** The switches the settings window keeps with one call. */
export const PREFERENCE_TOGGLES = [
    "minimizeToTray",
    "startMinimized",
    "voiceWidget",
    "voiceWidgetGameOnly",
    "launcher",
    "launcherClipboard",
    "launcherGameMode",
    "overlayQuickActions",
    "overlayClickable",
    "voiceWidgetPinned",
    "updateAutomatically"
] as const;

export type PreferenceToggle = (typeof PREFERENCE_TOGGLES)[number];

export interface PolarisLocal {
    /** The Manage window: hosts, app settings and updates, the app's own screen
     *  (`main/manage-requests.ts` checks every request). */
    readonly manage: {
        call(request: ManageRequest): Promise<unknown>;
        onChanged(listener: () => void): () => void;
    };
    /** Device plugins, the same calls the dashboard makes, from the Manage window. */
    readonly plugins: {
        get(): Promise<unknown>;
        refresh(): Promise<unknown>;
        install(id: string, accepted: readonly string[], requires: readonly string[]): Promise<unknown>;
        uninstall(id: string): Promise<unknown>;
        setEnabled(id: string, enabled: boolean): Promise<unknown>;
        runAction(id: string, action: string): Promise<unknown>;
        onChanged(listener: () => void): () => void;
    };
    /** The recovery screen over a Polaris page that failed. */
    readonly recovery: {
        state(): Promise<RecoveryState | null>;
        act(action: RecoveryAction): Promise<ManageOutcome>;
        onChanged(listener: () => void): () => void;
    };
    /** The season the main process drew the Polaris mark in for this window,
     *  as it came (`SEASON_ARGUMENT`); null for the plain mark. */
    readonly season: string | null;
    readonly connect: {
        /** The address in use, why it could not be opened if it could not, and
         *  every server kept. */
        state(): Promise<{
            readonly address: string | null;
            readonly error: string | null;
            readonly servers: readonly ServerRow[];
            /** Why Settings... opened this window instead of the host's
             *  Settings > This app. */
            readonly settings?: LocalSettingsState;
        }>;
        /** Open an address, adding it to the list with the name given, if any. */
        submit(address: string, name?: string): Promise<Outcome>;
        /** Whether a typed address is a Polaris, asked while it is typed. */
        check(address: string): Promise<AddressCheck>;
        /** Open a server from the list. */
        switchTo(origin: string): Promise<Outcome>;
        /** Put the hosts window away. */
        close(): Promise<void>;
        /** The Manage window: every host, the plugins and the app. */
        manage(): Promise<void>;
        /** Ask somebody for help with this computer, with or without a Polaris set up. */
        getHelp(): Promise<void>;
        /** Heard each time the page, kept open between visits, is shown again. */
        onShown?(listener: () => void): () => void;
        /** Open the host's update page (`readHostPath`) in the Polaris window,
         *  or say that it could not. */
        openOnHost?(path: string): Promise<HostPageOutcome>;
    };
    readonly apiKey: {
        state(): Promise<{ readonly server: string; readonly canKeep: boolean; }>;
        submit(key: string): Promise<Outcome>;
        cancel(): Promise<void>;
        /** Open Account > API keys in the main window. */
        openKeys(): Promise<void>;
    };
    readonly push: {
        state(): Promise<PushState>;
        chooseFolder(): Promise<string | null>;
        start(input: { readonly platform: string; }): Promise<Outcome>;
        cancel(): Promise<void>;
        openService(): Promise<void>;
        onEvent(listener: (event: PushEvent) => void): () => void;
    };
    readonly tv: TvInstallBridge;
    readonly overlay: {
        onStroke(listener: (stroke: MarkInput) => void): () => void;
    };
    readonly voiceWidget: {
        onView(listener: (view: WidgetView | null) => void): () => void;
        act(action: VoiceAction): Promise<boolean>;
        /** While locked, take clicks (true: the pointer is over a clickable
         *  region) or let them through to the game (false). */
        clickable(on: boolean): Promise<void>;
        /** A panel was dragged or resized to here, in the layer's pixels. */
        place(place: PlaceReport): Promise<void>;
    };
}

/** Installing on a TV, as the TV window and the dashboard's dialog both drive it. */
export interface TvInstallBridge {
    state(): Promise<TvInstallState>;
    find(): Promise<TvInstallState>;
    /** Lists the TVs plugged into this computer by USB with USB debugging on. */
    findUsb(): Promise<TvInstallState>;
    /** Stops a search; an install already under way runs to its end. */
    cancel(): Promise<TvInstallState>;
    /** `host` for a TV on the network, `usb` for one from `TvInstallState.usb`. `blockAds` grants what
     *  the launcher's "Block ads and trackers" needs; left out, it is not granted. `mode` wins over `home`,
     *  which pages older than it send alone: true is "system", false is "app". */
    start(
        input:
            | { readonly host: string; readonly mode?: TvInstallMode; readonly home?: boolean; readonly blockAds?: boolean; readonly code?: string }
            | { readonly usb: string; readonly mode?: TvInstallMode; readonly home?: boolean; readonly blockAds?: boolean }
    ): Promise<boolean>;
    onState(listener: (state: TvInstallState) => void): () => void;
}

/** system: Polaris TV becomes the TV's system, with every level of control the TV allows. app: installed, nothing else changed. */
export type TvInstallMode = "system" | "app";

/** One level of control the system mode tries, strongest first. */
export type TvControlRung = "home" | "stock-home" | "setup-wizard" | "secure-settings" | "notification-listener" | "install-packages" | "battery";

/** got: the TV allowed it, checked afterwards. refused: this TV said no. skipped: not tried on this TV. kept: left on to protect the saved Wi-Fi. restored: turned back on. */
export interface TvControl {
    readonly rung: TvControlRung;
    readonly state: "got" | "refused" | "skipped" | "kept" | "restored";
}

/** Where installing on a TV has got to. */
export type TvPhase =
    | "ready"
    | "searching"
    | "connecting"
    | "allow"
    | "checking"
    | "backup"
    | "download"
    | "install"
    | "home"
    | "control"
    | "closing"
    | "done"
    | "failed";

/** How it ended. */
export type TvOutcome =
    | "installed"
    | "installed-home"
    | "installed-home-refused"
    | "installed-home-unknown"
    | "installed-home-key"
    | "installed-home-key-off"
    | "home-key-not-released"
    | "adb-off"
    | "not-allowed"
    | "unreachable"
    | "not-android-tv"
    | "too-old"
    | "not-released"
    | "download-failed"
    | "key-failed"
    | "connection-lost"
    | "backup-failed"
    | "sideload-refused"
    | "install-failed"
    | "install-interrupted"
    | "usb-busy"
    | "usb-gone"
    | "needs-pairing"
    | "pairing-refused";

/** A TV plugged in by USB that offers ADB. */
export interface TvUsbDevice {
    readonly id: string;
    readonly name: string;
}

export interface TvInstallState {
    /** An address on another network that could not be reached at all; `outcome` is then "unreachable". */
    readonly blocked?: string | null;
    readonly phase: TvPhase;
    /** Addresses on this network that answer on the ADB port. */
    readonly found: readonly string[];
    /** TVs plugged in by USB; null until somebody looked. Present only on apps that install over USB. */
    readonly usb: readonly TvUsbDevice[] | null;
    /** Whether the USB list is being read now. */
    readonly usbListing: boolean;
    readonly outcome: TvOutcome | null;
    /** The folder the TV's backup was written to. */
    readonly backup: string | null;
    /** Whether the port refused afterwards; null until that was checked. */
    readonly closed: boolean | null;
    /** While the install waits on the TV: the one thing to do there. Absent on older apps. */
    readonly waiting?: TvWaiting | null;
    /** Whether this TV lets Polaris TV be Home, once it is known. Absent on older apps. */
    readonly home?: "offered" | "app-only" | "refused-by-maker" | null;
    /** Whether the TV was left on its link screen with this app's Polaris filled in. Absent on older apps. */
    readonly linking?: boolean | null;
    /** The name a found TV announced (its Cast name or model), by address. Absent on older apps. */
    readonly named?: Readonly<Record<string, string>>;
    /** What the system mode got, level by level; empty for an app-only install, null before. Absent on older apps. */
    readonly control?: readonly TvControl[] | null;
}

/** The instruction shown while waiting: turn on debugging (the menu path for this TV's platform), or accept the prompt. */
export interface TvWaiting {
    readonly step: "debugging" | "prompt";
    /** The `id` of these steps in the TV checker's data, so a page can show them in its own language. */
    readonly steps: string;
    readonly about: string;
    readonly press: string;
    readonly presses: number;
    readonly developer: string;
    readonly switches: readonly string[];
}

/** What the main process asks of the hidden page that holds a TV's USB connection. */
export type UsbRequest =
    | { readonly id: number; readonly op: "list"; }
    | { readonly id: number; readonly op: "open"; readonly device: string; }
    | { readonly id: number; readonly op: "close"; };

/** Its answer. `busy`: another program holds the device, or Windows has no driver
 *  for it; `gone`: it is no longer plugged in. */
export type UsbReply =
    | { readonly id: number; readonly ok: true; readonly devices?: readonly TvUsbDevice[]; }
    | { readonly id: number; readonly ok: false; readonly error: "busy" | "gone"; };

/** `window.polarisUsb`, on that page only. */
export interface UsbBridge {
    onRequest(listener: (request: UsbRequest) => void): void;
    reply(reply: UsbReply): void;
    /** One packet to send: header and payload, as two transfers. */
    onOut(listener: (header: Uint8Array, data: Uint8Array) => void): void;
    /** One packet read from the TV, header and payload together. */
    received(bytes: Uint8Array): void;
    /** The open device went away. */
    lost(): void;
}

/** A button on a notice. */
export interface NoticeButton {
    readonly id: string;
    readonly text: string;
}

/** A press on a notice's button, handed back to the page that raised it. */
export interface NoticeAction {
    readonly tag: string;
    readonly action: string;
}

/** An answer written on a notice, handed back to the page that raised it. */
export interface NoticeReply {
    readonly tag: string;
    readonly text: string;
}

/** What the spelling checker says about one word. */
export interface SpellingCheck {
    readonly misspelled: boolean;
    /** Replacements, best first; empty when it has none or the word is fine. */
    readonly suggestions: readonly string[];
}

/**
 * The page draws the right-click menu itself, so Electron raises no
 * `context-menu` event with its spelling suggestions and its clipboard roles:
 * these are those, asked for one at a time.
 */
export interface EditingBridge {
    /** Answered in the page's own process, from the same checker Electron uses. */
    spelling(word: string): SpellingCheck;
    addToDictionary(word: string): Promise<boolean>;
    /** The clipboard's text, or null when it was refused - only while the
     *  window has focus, as the browser's own clipboard API is. */
    readClipboard(): Promise<string | null>;
    writeClipboard(text: string): Promise<boolean>;
    /** Copies the picture at a point of the page, in CSS pixels, as pixels. */
    copyImageAt(x: number, y: number): Promise<boolean>;
    /** Downloads a picture, which asks where to save it. */
    saveImage(url: string): Promise<boolean>;
}

/** What `powerMonitor.getSystemIdleState` answers. */
export type SystemIdle = "active" | "idle" | "locked" | "unknown";

export const CHANNELS = {
    notify: "desktop:notify",
    noticeReply: "desktop:notice-reply",
    noticeAction: "desktop:notice-action",
    closeNotice: "desktop:close-notice",
    protectFromCapture: "desktop:protect-from-capture",
    signInInBrowser: "desktop:sign-in-in-browser",
    keyboardCaptureSet: "desktop:keyboard-capture",
    keyboardCaptureKey: "desktop:keyboard-capture-key",
    keyboardCaptureRelease: "desktop:keyboard-capture-release",
    remoteControlAvailable: "desktop:remote-control-available",
    remoteControlStart: "desktop:remote-control-start",
    remoteControlInput: "desktop:remote-control-input",
    remoteControlStop: "desktop:remote-control-stop",
    remoteControlStopped: "desktop:remote-control-stopped",
    pickFolder: "desktop:pick-folder",
    pushLocal: "desktop:push-local",
    openWindow: "desktop:open-window",
    gameActivity: "desktop:game-activity",
    gameCurrent: "desktop:game-current",
    gameCustom: "desktop:game-custom",
    musicActivity: "desktop:music-activity",
    musicCurrent: "desktop:music-current",
    gamePrograms: "desktop:game-programs",
    installTool: "desktop:install-tool",
    installRelease: "desktop:install-release",
    releaseInstallEvent: "desktop:release-install-event",
    computerState: "desktop:computer-state",
    computerPair: "desktop:computer-pair",
    computerForget: "desktop:computer-forget",
    computerPrepare: "desktop:computer-prepare",
    computerFolders: "desktop:computer-folders",
    computerPickFolder: "desktop:computer-pick-folder",
    computerRemoveFolder: "desktop:computer-remove-folder",
    computerEvent: "desktop:computer-event",
    defaultBrowser: "desktop:default-browser",
    systemIdle: "desktop:system-idle",
    receiptPrintersList: "desktop:receipt-printers-list",
    receiptPrintersRaw: "desktop:receipt-printers-raw",
    receiptPrintersPage: "desktop:receipt-printers-page",
    remoteDesktopProbe: "desktop:remote-desktop-probe",
    remoteDesktopOpen: "desktop:remote-desktop-open",
    keyWrapSeal: "desktop:key-wrap-seal",
    keyWrapOpen: "desktop:key-wrap-open",
    integrityCheck: "desktop:integrity-check",
    editAddWord: "desktop:edit-add-word",
    editReadClipboard: "desktop:edit-read-clipboard",
    editWriteClipboard: "desktop:edit-write-clipboard",
    editCopyImage: "desktop:edit-copy-image",
    editSaveImage: "desktop:edit-save-image",
    openOutside: "desktop:open-outside",
    linkNotice: "desktop:link-notice",
    windowShown: "desktop:window-shown",
    navigate: "desktop:navigate",
    navigateReady: "desktop:navigate-ready",
    callHotkeys: "desktop:call-hotkeys",
    callHotkey: "desktop:call-hotkey",
    voiceState: "desktop:voice-state",
    voiceAction: "desktop:voice-action",
    callAction: "desktop:call-action",
    widgetView: "desktop:widget-view",
    widgetAction: "desktop:widget-action",
    widgetClickable: "desktop:widget-clickable",
    widgetPlace: "desktop:widget-place",
    appSettingsResetOverlay: "desktop:app-settings-reset-overlay",
    appSettingsOverlayShortcut: "desktop:app-settings-overlay-shortcut",
    appSettingsOverlayGame: "desktop:app-settings-overlay-game",
    openServers: "desktop:open-servers",
    appSettingsGet: "desktop:app-settings-get",
    appSettingsSet: "desktop:app-settings-set",
    appSettingsRecord: "desktop:app-settings-record",
    appSettingsShortcut: "desktop:app-settings-shortcut",
    appSettingsClearClipboard: "desktop:app-settings-clear-clipboard",
    appSettingsRelaunch: "desktop:app-settings-relaunch",
    appSettingsHosts: "desktop:app-settings-hosts",
    appSettingsAnnounce: "desktop:app-settings-announce",
    hostsList: "desktop:hosts-list",
    hostsCheck: "desktop:hosts-check",
    hostsAdd: "desktop:hosts-add",
    hostsSwitch: "desktop:hosts-switch",
    hostsEdit: "desktop:hosts-edit",
    hostsRemove: "desktop:hosts-remove",
    hostsStatus: "desktop:hosts-status",
    hostsLink: "desktop:hosts-link",
    hostsCopy: "desktop:hosts-copy",
    hostsExport: "desktop:hosts-export",
    hostsOpen: "desktop:hosts-open",
    hostsImport: "desktop:hosts-import",
    appSettingsChanged: "desktop:app-settings-changed",
    appSettingsOpen: "desktop:app-settings-open",
    pluginsGet: "desktop:plugins-get",
    pluginsRefresh: "desktop:plugins-refresh",
    pluginsInstall: "desktop:plugins-install",
    pluginsUninstall: "desktop:plugins-uninstall",
    pluginsEnable: "desktop:plugins-enable",
    pluginsSettings: "desktop:plugins-settings",
    pluginsSetSetting: "desktop:plugins-set-setting",
    pluginsSetAutoUpdate: "desktop:plugins-set-auto-update",
    pluginsViewCall: "desktop:plugins-view-call",
    pluginsChanged: "desktop:plugins-changed",
    pluginsOpen: "desktop:plugins-open",
    pluginsLive: "desktop:plugins-live",
    pluginsLiveGet: "desktop:plugins-live-get",
    pluginsProgramIcons: "desktop:plugins-program-icons",
    pluginsLevels: "desktop:plugins-levels",
    pluginsFrame: "desktop:plugins-frame",
    pluginsWatch: "desktop:plugins-watch",
    pluginsOfficial: "desktop:plugins-official",
    pluginsAction: "desktop:plugins-action",
    pluginsProfile: "desktop:plugins-profile",
    deviceActions: "desktop:device-actions",
    discord: "desktop:discord",
    discordChanged: "desktop:discord-changed",
    openMailDefaults: "desktop:open-mail-defaults",
    appBadge: "desktop:app-badge",
    appIcon: "desktop:app-icon",
    textSizeSeen: "desktop:text-size-seen",
    perfReport: "desktop:perf-report",
    softwareCompositing: "desktop:software-compositing",
    textSize: "local:text-size",
    textSizeChanged: "local:text-size-changed",
    shareSources: "desktop:share-sources",
    chooseShare: "desktop:choose-share",
    drawOnShare: "desktop:draw-on-share",
    markOnShare: "desktop:mark-on-share",
    canDrawOnShare: "desktop:can-draw-on-share",
    stopDrawing: "desktop:stop-drawing",
    titleBarColors: "desktop:title-bar-colors",
    updateReady: "desktop:update-ready",
    updateCurrent: "desktop:update-current",
    relaunched: "desktop:relaunched",
    holdCall: "desktop:hold-call",
    installUpdate: "desktop:install-update",
    checkUpdates: "desktop:check-updates",
    vpnDeviceName: "desktop:vpn-device-name",
    vpnKey: "desktop:vpn-key",
    vpnUp: "desktop:vpn-up",
    vpnDown: "desktop:vpn-down",
    vpnStatus: "desktop:vpn-status",
    vpnJoin: "desktop:vpn-join",
    offerUpdate: "desktop:offer-update",
    reportBusy: "desktop:report-busy",
    overlayStroke: "desktop:overlay-stroke",
    manage: "local:manage",
    manageChanged: "local:manage-changed",
    recoveryState: "local:recovery-state",
    recoveryAct: "local:recovery-act",
    recoveryChanged: "local:recovery-changed",
    connectManage: "local:connect-manage",
    connectState: "local:connect-state",
    connectSubmit: "local:connect-submit",
    connectSwitch: "local:connect-switch",
    connectCheck: "local:connect-check",
    connectClose: "local:connect-close",
    connectGetHelp: "local:connect-get-help",
    connectShown: "local:connect-shown",
    connectOpenOnHost: "local:connect-open-on-host",
    keyState: "local:key-state",
    keySubmit: "local:key-submit",
    keyCancel: "local:key-cancel",
    keyOpen: "local:key-open",
    pushState: "local:push-state",
    pushChoose: "local:push-choose",
    pushStart: "local:push-start",
    pushCancel: "local:push-cancel",
    pushOpenService: "local:push-open-service",
    pushEvent: "local:push-event",
    tvOpen: "desktop:tv-open",
    launcherShow: "desktop:launcher-show",
    tvState: "local:tv-state",
    tvFind: "local:tv-find",
    tvStart: "local:tv-start",
    tvCancel: "local:tv-cancel",
    tvFindUsb: "local:tv-find-usb",
    usbRequest: "usb:request",
    usbReply: "usb:reply",
    usbOut: "usb:out",
    usbIn: "usb:in",
    usbLost: "usb:lost",
    tvEvent: "local:tv-event"
} as const;

/** The argument that carries this app's version into the dashboard's preload. */
export const VERSION_ARGUMENT = "--polaris-desktop-version=";

/** The argument that carries the account's text size into the app's own
 *  windows' preload, so the first paint is at it without a synchronous call. */
export const TEXT_SIZE_ARGUMENT = "--polaris-text-size=";

/** The season an app's own window draws the Polaris mark in, as an argument of the window. */
export const SEASON_ARGUMENT = "--polaris-season=";
