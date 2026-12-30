/**
 * Polaris for the desktop: a client of one Polaris instance.
 *
 * Unlike a self-contained desktop build, nothing of Polaris runs here - the app
 * opens the instance the person points it at, in windows held to that origin,
 * and adds what a browser tab cannot do: notices drawn by the operating system,
 * a folder zipped from the disk for "Upload a folder", and pushing a build made
 * with this computer's Docker.
 *
 * The first run asks for the address. It is asked whether it is a Polaris
 * (`shared/server-identity`) as it is typed and again before it is kept, so the form says "that is not Polaris" instead of opening a window onto
 * somebody else's page, and a window that later fails to load comes back to the
 * same form with the reason in words - unless the address simply stopped
 * answering and the same Polaris proves itself on a local address, which the
 * window then uses until the usual one answers again (`window-failover`).
 * Every address opened is kept in a list
 * (Servers, in the tray icon - File on macOS), so going to another Polaris and
 * back is a press, not typing.
 */

// First: its first line is when the bundle began to run.
import { markStartup, startupMarked, writeStartupLog } from "./startup-log";
import { join } from "node:path";
import { pluginLogTail, pluginShortcutsNow, pluginsSnapshotNow, registerPluginViewScheme, startDevicePlugins, stopDevicePlugins } from "./plugins/electron";
import { HOST_PLUGINS_PATH, HOST_UPDATE_ACCESS_PATH, hostsRoute, readSettingsProbe, readUpdateAccess, settingsRoute, type HostPageOutcome, type LocalSettingsState, type SettingsPlace, type SettingsProbe } from "@/shared/settings-route";
import { openTvInstall } from "./tv-install";
import { anyPageBusy, registerIpc } from "./ipc";
import { runner } from "./runner";
import { anyCallHeld, holdsCall, releaseCallHotkeys } from "./call-hotkeys";
import * as launcher from "./launcher";
import { closeVoiceWidget, refreshVoiceWidget, setVoiceWidgetGame } from "./voice-widget";
import { DEEP_LINK_SCHEME, deepLinkIn, readDeepLink } from "@/shared/deep-link";
import { DeepLinks } from "./deep-links";
import * as browserSignIn from "./browser-sign-in";
import { registerMailHandler } from "./mail-handler";
import { installContextMenu } from "./context-menu";
import { mailtoIn, mailtoPath } from "@/shared/mailto";
import { GameWatcher, gameKindRules, type GameKindRules } from "./game-detect";
import { MusicWatcher } from "./media-detect";
import { installedGames, lastListedApps } from "./launcher-apps";
import { gameKinds, gameKindsRevision, onGameKindsChange } from "./game-kinds";
import { showNotice } from "./notices";
import { forgetHandoffTickets, keepHandoffTickets as persistHandoffTickets, loadHandoffTickets } from "./handoff-ticket-store";
import { forgetIpAccess, ipAccessEntries, keepIpAccess } from "./ip-access-store";
import { domainReplySchema, domainToOffer, IP_ACCESS_PATH, ipAccessHeaderFor, ipAccessPinScope, parseAccessLink, redeemReplySchema, type AccessLink } from "@/shared/access-link";
import { dropApiKey } from "./key-flow";
import { pushRunning } from "./push-local";
import { keepHiddenOnRestart, RESTART_HIDDEN_ARG, trace, watchForUpdates, type FirstCheck, type Update } from "./updates";
import { decideAtLaunch } from "./launch-update";
import { openLaunchSplash } from "./launch-splash";
import { safeToApply } from "./idle-apply";
import { remoteDesktopsOpen } from "./remote-desktop-gateway";
import { openBeforeChecking } from "./open-first";
import { RESTART_BEFORE_OPENING_MS, UpdateReadyState } from "./update-ready";
import { CHANNELS, type AddressCheck, type HostStatus, type Outcome, type PreferenceToggle } from "@/shared/bridge";
import { allowPermission } from "./permissions";
import { installBluetoothChooser, installDeviceChoosers } from "./receipt-printers-electron";
import * as hostTransfer from "./host-transfer";
import { handledSquirrelEvent } from "./squirrel";
import { learnServedIcon, restoreAppIcon } from "./app-icon";
import { closeOnceShown } from "./window-front";
import { installScreenShare, sharedSource } from "./screen-share";
import { installTray, setTrayHelping } from "./tray";
import { openHelp, startSupport, supportActive } from "./support/electron";
import { helpLinkIn } from "@/shared/support";
import { appItems, hideMenuBar, installMenu, type MenuActions, type MenuUpdate } from "./menu";
import { sameHost, serverAddressSchema } from "@/shared/server-address";
import { describeServer, listServers, normalizeServerName, renameServer, replaceServer, sameInstanceWords, SERVER_NAME_MAX, withoutServer, withServer } from "@/shared/servers";
import { setOpenAtLogin, startedAtLogin } from "./login-item";
import { restoredPlace } from "@/shared/window-place";
import * as settings from "./settings";
import { cancelRelaunch, holdCall, loadRelaunch, markRelaunch, relaunched } from "./relaunch";
import { savedServers, serverAddress, setSavedServers, setServerAddress } from "./settings";
import { backIndex, isDashboardPage, serverPath } from "./navigation";
import { openInPage } from "./page-router";
import { kindOf, openLocalSheet, openLocalWindow, openPolarisWindow, warmLocalSheet, type LocalSheet } from "./windows";
import { app, autoUpdater, BrowserWindow, clipboard, dialog, ipcMain, net, powerMonitor, screen, session, webContents, type WebContents } from "electron";
import { describeNetError, describeOfflinePage, errorText, finishedLoad, isCertificateError, netErrorCode, RECONNECTS_WORDS } from "./reachability";
import { createReconnector, RECONNECT_PROBE_MS } from "./reconnect";
import { sameInstanceAs } from "./same-instance";
import { addressWords, failoverFor, instanceRecordFor } from "./polaris-api";
import { AUTHORITY_INVALID, USE_CHROMIUM, pinScope, verifyDecision } from "./local-ca-pin";
import {
    activeOrigin,
    backStep,
    failedLoadStep,
    HANDOFF_STORAGE_KEY,
    readHandoffTickets,
    readMoveCheck,
    MOVE_CHECK_SCRIPT,
    OPEN_PAGE_CHECK_MS,
    samePlaceOn,
    signedInLoad,
    titleWith,
    type HandoffTickets
} from "./window-failover";
import { openExternal } from "./open-external";
import { perfEvent, startPerfWatch } from "./perf-watch";
import { channelLabel, watchIpc } from "./ipc-watch";
import { release } from "node:os";
import { recoveryWords } from "./page-recovery";
import { watchPageHealth, type PageHealth } from "./page-health";
import type { ManageHost, ManageSection, RecoveryAction, RecoveryState } from "./manage-requests";
import { diagnosticsReport } from "./diagnostics";
import { antivirusHelpUrl, antivirusNotice } from "./antivirus-help";
import { onSpawnDenied } from "./spawn-guard";
import { installDeviceHeaders } from "./device-headers";
import { startNativeHost } from "./native-host/service";
import { DEFAULT_HOLD_MS, UNTRUSTED_WORDS } from "../../../../dashboard/packages/core/src/instance-fallback";
import { createServerCheck, describeVerdict, probeServer, type ServerVerdict } from "@/shared/server-identity";

/** Where "Send a report" opens a new report: the project's own tracker. */
const REPORT_URL = "https://github.com/FJRG2007/polaris/issues/new";

/** Where the dashboard opens, the same as the installable app's start page. */
const START = "/home";

let current: string | null = null;
/** The updater, once it is watching: what "Check for updates" asks. */
let updateWatch: FirstCheck | null = null;
let main: BrowserWindow | null = null;
/** The sign-in waiting in the system browser, if any (`browser-sign-in`). */
let pendingSignIn: browserSignIn.BrowserSignIn | null = null;
let connect: BrowserWindow | null = null;
/** The settings laid over the Polaris window, when there is one to lay them on. */
let sheet: LocalSheet | null = null;
/** The page of the main window that said it draws the app's settings, by its
 *  contents' id; cleared as that page navigates away, fails or dies. */
let settingsPage: number | null = null;
/** The same page, when it said it manages the hosts as well (Settings > This app > Hosts). */
let hostsPage: number | null = null;
/** Why the hosts window is open, when Settings... opened it; read by that page. */
let localSettings: LocalSettingsState = { reason: null };

let loadError: string | null = null;

/**
 * The game running on this computer, told to the main window as it changes and
 * every minute while it runs. Only the main window: it is the one page that
 * reports it to Polaris, so a second window open on a log does not report it
 * twice. A game that starts while no window is open is told to the next one as
 * soon as it asks (`gameCurrent`). Games installed by a store are known by
 * their folder, from the launcher's listing of them (`installedGames`).
 */
const games = new GameWatcher((game) => {
    setVoiceWidgetGame(game && { key: game.key, name: game.name });
    if (main && !main.isDestroyed()) main.webContents.send(CHANNELS.gameActivity, game);
}, undefined, () => installedGames());
/**
 * The song the Spotify app on this computer is playing, told to the main window
 * the same way as the game: the page reports it, so a linked account and this
 * reading meet on the server, where the linked one wins.
 */
const music = new MusicWatcher((track) => {
    if (main && !main.isDestroyed()) main.webContents.send(CHANNELS.musicActivity, track);
});
// Game mode: the launcher's key reaches the game while it is in front.
// The launcher's "Treat as Game" / "Treat as Application" choices, worked
// out again only when a choice or the program listing changes.
let kindRules: { apps: readonly unknown[]; revision: number; rules: GameKindRules; } | null = null;
games.setKindRules(() => {
    const apps = lastListedApps();
    const revision = gameKindsRevision();
    if (!kindRules || kindRules.apps !== apps || kindRules.revision !== revision) kindRules = { apps, revision, rules: gameKindRules(apps, gameKinds()) };
    return kindRules.rules;
});
onGameKindsChange(() => games.lookAgain());
games.onForeground((busy) => {
    launcher.followGameForeground(busy);
    perfEvent("game-front", { busy });
});

/**
 * The same Polaris on a local address that proved it is this instance, while
 * the usual address is not answering and the windows are on it; else null.
 * `current` stays the usual address - the server's identity for its key, its
 * settings and its place on the list.
 */
let alternate: string | null = null;
/** The page's tickets for the other addresses of `current`, read while it is on the
 *  usual address (`keepHandoffTickets`), so a move can arrive signed in. */
let handoffTickets: HandoffTickets | null = null;
let ticketReader: ReturnType<typeof setInterval> | undefined;
/** Checks an open window on the usual address still answers (`moveOpenPage`). */
let openPageWatcher: ReturnType<typeof setInterval> | undefined;
let movingOpenPage = false;
/** Asks the usual address again while the windows are on the alternate. */
let recheck: ReturnType<typeof setInterval> | null = null;

/** The one origin Polaris windows may be on right now (see `activeOrigin`). */
const server = (): string | null => activeOrigin(current, alternate);

/** Back to the usual address for good: a server switched or removed, or the usual one answering again. */
function dropAlternate(): void {
    alternate = null;
    if (recheck) clearInterval(recheck);
    recheck = null;
}

/**
 * The update installed and waiting for a restart, told to every Polaris window
 * as it changes so the page's header can offer the restart. A window opened
 * later asks for it (`updateCurrent`).
 */
/** The page of the Polaris window in front - the focused one, else the main
 *  one - by its web contents, or null when neither is a Polaris page. */
function frontPage(): number | null {
    const focused = BrowserWindow.getFocusedWindow();
    const window = focused && kindOf(focused.webContents) === "polaris" ? focused : main;
    const origin = server();
    if (!window || window.isDestroyed() || !origin || !isDashboardPage(window.webContents.getURL(), origin)) return null;
    return window.webContents.id;
}

const updates = new UpdateReadyState((state) => {
    for (const window of BrowserWindow.getAllWindows()) {
        const contents = window.webContents;
        if (contents.isDestroyed() || kindOf(contents) !== "polaris") continue;
        const origin = server();
        if (origin && isDashboardPage(contents.getURL(), origin)) contents.send(CHANNELS.updateReady, state);
    }
});

/** Show the Polaris - at a path when one is given - in the main window. */
function showPolaris(path?: string): void {
    // A failed page cannot draw its plugins screen: the app's own does.
    if (path?.startsWith(HOST_PLUGINS_PATH) && health?.watch.failure()) return openManage("plugins");
    const origin = server();
    if (!origin) {
        openConnect();
        return;
    }
    const url = (path && serverPath(path, origin)) || null;
    if (main && !main.isDestroyed()) {
        // Through the page's own router when it takes paths, so a call on it stays up.
        if (url) openInPage(main.webContents, url, origin);
        if (main.isMinimized()) main.restore();
        main.show();
        main.focus();
        return;
    }
    openMain(url ?? `${origin}${START}`);
}

/** Ask before a link leaves the Polaris in use. No is the default: a website may
 *  have started it. */
async function confirmSwitch(origin: string): Promise<boolean> {
    const { response } = await dialog.showMessageBox({
        type: "question",
        buttons: ["Switch", "Stay here"],
        defaultId: 1,
        cancelId: 1,
        message: `Switch to ${new URL(origin).host}?`,
        detail: "A link asked to open a page there. Switching closes the Polaris windows open now."
    });
    return response === 0;
}

/** Send the sign-in to the system browser; the code comes back on polaris://signin. */
async function signInInBrowser(): Promise<boolean> {
    if (!current) return false;
    pendingSignIn = browserSignIn.startBrowserSignIn(current);
    openExternal(browserSignIn.browserSignInUrl(pendingSignIn));
    return true;
}

/** A polaris://signin link: trade its code for the main window's own session,
 *  only when it answers the sign-in this app started. Anything else is dropped. */
function finishSignIn(link: browserSignIn.SignInLink): void {
    const flow = pendingSignIn;
    if (!browserSignIn.answers(flow, link) || !flow) return;
    pendingSignIn = null;
    if (!main || main.isDestroyed() || current !== flow.server) return;
    const load = browserSignIn.exchangeLoad(flow, link);
    void main.loadURL(load.url, {
        postData: [{ type: "rawData", bytes: Buffer.from(load.body) }],
        extraHeaders: "Content-Type: application/x-www-form-urlencoded\nX-Polaris-Desktop-Sign-In: 1"
    });
    showPolaris();
}

/** What a launch's arguments ask to open: a polaris:// page, or the composer for
 *  a mailto link (on the Polaris in use). */
function startedFor(argv: readonly string[]) {
    const mail = mailtoIn(argv);
    return deepLinkIn(argv) ?? (mail ? { server: null, path: mail } : null);
}

/** A `polaris://help/...` link that arrived before the app was ready. */
let helpLink = helpLinkIn(process.argv);

/** Get help, with the link's code filled in; connecting still takes a press. */
function arriveHelp(link: string): void {
    if (app.isReady()) openHelp(link);
    else helpLink = link;
}

const deepLinks = new DeepLinks(
    {
        current: () => current,
        saved: () => savedServers().map((saved) => saved.origin),
        show: showPolaris,
        confirmSwitch,
        switchTo: switchOrSayWhy,
        openInBrowser: (url) => openExternal(url)
    },
    startedFor(process.argv)
);

/** The first window: what the app was started for, and always something on
 *  screen, since a link the browser took opens nothing here. */
function showOpening(): void {
    deepLinks.opened();
    if (!main && !connect) showPolaris();
    if (helpLink) openHelp(helpLink);
    helpLink = null;
}

/** Where each start's timings go (`startup-log.ts`). */
/**
 * "Copy diagnostics" - the tray, Help, the dialog of a page that stopped
 * answering: the logs that carry nothing personal (`diagnostics.ts`), on the
 * clipboard, to paste to whoever is helping.
 */
async function copyDiagnostics(): Promise<void> {
    const words = recoveryWords(app.getLocale());
    try {
        const about = { version: app.getVersion(), electron: process.versions.electron ?? "-", os: `${process.platform}-${release()}-${process.arch}`, uptimeSeconds: process.uptime() };
        await clipboard.writeText(await diagnosticsReport(join(app.getPath("userData"), "logs"), about));
        await dialog.showMessageBox({ type: "info", message: words.copied, detail: words.copiedDetail });
    } catch {
        await dialog.showMessageBox({ type: "warning", message: words.copyFailed, detail: words.copyFailedDetail }).catch(() => undefined);
    }
}

function startupLogPath(): string {
    return join(app.getPath("userData"), "logs", "startup.log");
}

/** Whether this start was the computer's, at sign-in. Read once. */
let startedByLogin = false;

/** The first window to draw ends the start: its timings are written then, once.
 *  Every window is watched until one has, since the first may close before. */
function timeStartup(window: BrowserWindow): void {
    if (startupMarked("painted")) return;
    markStartup("window");
    window.once("ready-to-show", () => {
        markStartup("painted");
        // After the window's own handler, which shows it unless it starts in the tray.
        setTimeout(() => {
            if (!window.isDestroyed() && window.isVisible()) markStartup("shown");
            void writeStartupLog(startupLogPath(), app.getVersion(), startedByLogin);
        }, 0);
    });
}

/** How long a window has to sit still before where it is gets written down. */
const PLACE_SETTLES_MS = 400;

/** Where the main window opens: where it was, if that place still exists. */
function savedPlace(): ReturnType<typeof restoredPlace> | undefined {
    const place = settings.windowPlace();
    if (!place) return undefined;
    const areas = screen.getAllDisplays().map((display) => display.workArea);
    return restoredPlace(place, areas, screen.getPrimaryDisplay().workArea);
}

/** Keep where the window is, and write it once more on closing: an update closes it. */
function rememberPlace(window: BrowserWindow): void {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const write = () => {
        clearTimeout(timer);
        if (window.isDestroyed() || window.isFullScreen()) return;
        settings.setWindowPlace({ ...window.getNormalBounds(), maximized: window.isMaximized() });
    };
    const settle = () => {
        clearTimeout(timer);
        timer = setTimeout(write, PLACE_SETTLES_MS);
    };
    window.on("resize", settle);
    window.on("move", settle);
    window.on("maximize", settle);
    window.on("unmaximize", settle);
    window.on("close", write);
}

/**
 * Where the same Polaris answers now, as the failover in `polaris-api` finds it:
 * a local address only after it signed a fresh challenge with the key learned
 * over the usual one, over TLS this computer trusts or that chains to the local
 * CA learned over the usual address (`local-ca-pin`). Null when nothing
 * was learned about the server yet.
 */
async function provenAddress(): Promise<{ readonly origin: string; readonly untrusted: boolean; } | null> {
    const primary = current;
    const failover = primary ? failoverFor(primary) : undefined;
    if (!primary || !failover) return null;
    const origin = await failover.resolve().catch(() => primary);
    return { origin, untrusted: failover.status().untrusted.length > 0 };
}

/** Put the main window on `to` - an alternate the failover proved, or null for
 *  the usual address - at the place it is on now. */
function moveTo(window: BrowserWindow, to: string | null, from = window.webContents.getURL(), carry = ""): void {
    const primary = current;
    if (!primary) return;
    const origin = to ?? primary;
    // After a restart the page has not handed any over yet, and the usual address
    // may be the one that is gone: the ones kept from the last run are used.
    if (to) handoffTickets ??= loadHandoffTickets(primary);
    if (to) {
        alternate = to;
        watchForPrimary(window);
    } else dropAlternate();
    window.setTitle(titleWith(window.webContents.getTitle(), to ? addressWords(primary) : null));
    // To a proven alternate with a ticket the page was given for it: arrive signed
    // in (`signedInLoad`). The ticket is single-use, so it is dropped here.
    const signedIn = to ? signedInLoad(to, from, handoffTickets, Date.now(), carry) : null;
    if (to && signedIn) {
        const { [to]: _used, ...rest } = handoffTickets ?? {};
        handoffTickets = rest;
        persistHandoffTickets(primary, rest);
        void window.loadURL(signedIn.url, {
            postData: [{ type: "rawData", bytes: Buffer.from(signedIn.body) }],
            extraHeaders: "Content-Type: application/x-www-form-urlencoded\nX-Polaris-Handoff: 1"
        });
        return;
    }
    void window.loadURL(samePlaceOn(from, origin) ?? `${origin}${START}`);
}

/**
 * The window is open on the usual address and its page is still there, but the
 * usual address stopped answering: move it to the proven local address now,
 * signed in, instead of waiting for a load to fail. Only with a ticket for exactly
 * that address, only when the page says nothing would be lost, never during a
 * call; its screen's hand-over rides along. Otherwise the window stays, and the
 * next check - or a failed load - tries again.
 */
async function moveOpenPage(window: BrowserWindow): Promise<void> {
    const primary = current;
    if (movingOpenPage || !primary || alternate || window.isDestroyed()) return;
    const failover = failoverFor(primary);
    if (!failover || window.webContents.isLoading()) return;
    const from = window.webContents.getURL();
    try {
        if (new URL(from).origin !== new URL(primary).origin) return;
    } catch {
        return;
    }
    movingOpenPage = true;
    try {
        const resolved = await failover.resolve().catch(() => primary);
        if (resolved === primary || current !== primary || alternate || window.isDestroyed()) return;
        if (!signedInLoad(resolved, from, handoffTickets) || holdsCall(window.webContents)) return;
        const answer: unknown = await window.webContents.executeJavaScript(MOVE_CHECK_SCRIPT, true).catch(() => null);
        const check = readMoveCheck(answer);
        if (!check.safe || current !== primary || alternate || window.isDestroyed()) return;
        if (window.webContents.getURL() !== from) return;
        showNotice({ title: "Polaris", body: addressWords(primary) ?? undefined, tag: "polaris-address", silent: true, once: true });
        moveTo(window, resolved, from, check.carry);
    } finally {
        movingOpenPage = false;
    }
}

/** Read the page's tickets while it is a Polaris page on the usual address. An
 *  older dashboard keeps none, and the move then lands on its sign-in as before. */
function keepHandoffTickets(window: BrowserWindow): void {
    void window.webContents
        .executeJavaScript(`sessionStorage.getItem(${JSON.stringify(HANDOFF_STORAGE_KEY)})`)
        .then((raw: unknown) => {
            const read = readHandoffTickets(raw);
            if (!read) return;
            handoffTickets = read;
            if (current) persistHandoffTickets(current, read);
        })
        .catch(() => undefined);
}

/** Ask the usual address again on the failover's own rhythm while the window is
 *  on the alternate, and go back once it answers. */
function watchForPrimary(window: BrowserWindow): void {
    if (recheck) clearInterval(recheck);
    // One wait for the person to leave the window, however many rechecks find the usual address answering.
    let waitingForBlur = false;
    // Rechecks in a row that found the usual address answering (`ANSWERS_BEFORE_BACK`).
    let answers = 0;
    recheck = setInterval(() => {
        const primary = current;
        const failover = primary ? failoverFor(primary) : undefined;
        if (!primary || !failover || !alternate || window.isDestroyed()) {
            dropAlternate();
            return;
        }
        void failover
            .resolve()
            .then((resolved) => {
                if (current !== primary || !alternate || window.isDestroyed()) return;
                // Moving loads another page, and a call does not survive that:
                // the person was taken out of it with the window in the
                // background and nothing said. The alternate is the same
                // Polaris, so the window stays on it until the call is over.
                if (holdsCall(window.webContents)) return;
                answers = resolved === primary ? answers + 1 : 0;
                const idleMs = powerMonitor.getSystemIdleTime() * 1000;
                const step = backStep(resolved, primary, window.isFocused(), answers, idleMs);
                if (step === "now") moveTo(window, null);
                if (step !== "on-blur" || waitingForBlur) return;
                waitingForBlur = true;
                window.once("blur", () => {
                    waitingForBlur = false;
                    if (window.isDestroyed() || holdsCall(window.webContents)) return;
                    if (current === primary && alternate) moveTo(window, null);
                });
            })
            .catch(() => undefined);
    }, DEFAULT_HOLD_MS);
}

/**
 * The address the window is on did not answer at `failedUrl`: go to the same
 * Polaris elsewhere if one proves itself. Answers whether that is in hand, or
 * why not - `untrusted` when a local address failed only on its certificate.
 */
async function failOver(window: BrowserWindow, failedUrl: string): Promise<"moved" | "none" | "untrusted"> {
    const primary = current;
    const found = await provenAddress().catch(() => null);
    if (!primary || current !== primary || window.isDestroyed()) return "moved";
    if (found && found.origin !== primary) {
        if (found.origin !== alternate) {
            showNotice({ title: "Polaris", body: addressWords(primary) ?? undefined, tag: "polaris-address", silent: true, once: true });
        }
        moveTo(window, found.origin, failedUrl);
        return "moved";
    }
    if (alternate) {
        // The alternate stopped answering: the usual address gets one more go, and
        // its own failure comes back here with no alternate left.
        moveTo(window, null, failedUrl);
        return "moved";
    }
    return found?.untrusted ? "untrusted" : "none";
}

/** Whether the app is on its way out, when closing a window must close it. */
let quitting = false;

/** Started by the computer with "Start in the tray" on: the first window waits in
 *  the tray. Read once. */
let startHidden = false;

function openMain(url: string): void {
    const hidden = startHidden;
    startHidden = false;
    const window = openPolarisWindow(url, server, { ...savedPlace(), hidden });
    timeStartup(window);
    installBluetoothChooser(window.webContents, server);
    main = window;
    rememberPlace(window);
    const pageHealth = watchPageHealth(window, {
        home: () => {
            const origin = server();
            return origin ? `${origin}${START}` : null;
        },
        changed: (failure) => {
            if (current) {
                if (failure) broken.add(current);
                else broken.delete(current);
            }
            tellOwnScreens();
        }
    });
    health = pageHealth;
    window.on("closed", () => {
        if (health === pageHealth) health = null;
    });
    const { watch } = pageHealth;
    // A start that shows no window says once that it happened, or it reads as
    // Polaris not having opened with the computer at all.
    if (hidden) {
        showNotice({
            title: "Polaris is running",
            body: `It opened with the computer and waits in the ${process.platform === "darwin" ? "menu bar" : "tray"}. Click to open it.`,
            tag: "opened-at-login",
            silent: true,
            onClick: () => showPolaris()
        });
    }
    // Closing the window somebody uses keeps Polaris in the tray, the way a chat
    // app does, so a call or a notification is not lost to a click on the X.
    // A window closed on purpose - leaving the server, giving up on it - is no
    // longer `main` by then, and quitting closes it for real.
    window.on("close", (event) => {
        if (quitting || main !== window || !settings.toggle("minimizeToTray")) return;
        event.preventDefault();
        if (window.isFullScreen()) {
            window.once("leave-full-screen", () => window.hide());
            window.setFullScreen(false);
            return;
        }
        window.hide();
    });
    let offline = false;
    let failingOver = false;
    let loadFailed = false;

    /** Say why on the recovery screen, and keep asking until the host answers. */
    const giveUp = (error: string) => {
        loadError = `${error} ${RECONNECTS_WORDS}`;
        dropAlternate();
        watch.failedLoad(loadError);
        reconnect();
    };

    // A page that said it draws the settings stops counting the moment another
    // document begins loading, so an older host, or none, gets the app's own page.
    // The id is read now: by the time "closed" fires the window's contents are
    // destroyed, and reading them then throws in the main process.
    const pageId = window.webContents.id;
    const forgetSettingsPage = () => {
        if (settingsPage === pageId) settingsPage = null;
        if (hostsPage === pageId) hostsPage = null;
    };
    window.webContents.on("did-start-navigation", (details) => {
        if (!details.isMainFrame || details.isSameDocument) return;
        loadFailed = false;
        forgetSettingsPage();
    });
    window.webContents.on("render-process-gone", forgetSettingsPage);
    window.on("closed", forgetSettingsPage);
    window.webContents.on("did-fail-load", (_event, code, description, failedUrl, isMainFrame) => {
        const origin = server();
        if (!isMainFrame || !origin) return;
        const step = failedLoadStep(code, description, failedUrl, origin);
        if (step === "ignore") return;
        offline = false;
        loadFailed = true;
        watch.failedLoad(null);
        const error = describeNetError(netErrorCode(description), new URL(origin).host);
        if (step === "error") return giveUp(error);
        if (failingOver) return;
        failingOver = true;
        void failOver(window, failedUrl).then((outcome) => {
            failingOver = false;
            if (outcome !== "moved") giveUp(outcome === "untrusted" ? `${error} ${UNTRUSTED_WORDS}` : error);
        });
    });
    // The Polaris's own worker answers for it when it is gone, so this load
    // succeeded. That is the address not answering, so the same Polaris is looked
    // for elsewhere first; failing that the window stays for its Try again, and the
    // servers window is the way to the others.
    // The main frame's HTTP status: a gateway error from the edge while the
    // dashboard restarts is a finished load, but not a Polaris.
    let mainStatus = 0;
    window.webContents.on("did-navigate", (_event, _url, httpResponseCode) => {
        mainStatus = httpResponseCode;
    });
    window.webContents.on("did-finish-load", () => {
        // The app's own settings page, loaded out of sight now that this one is
        // in, so opening it from here (offline included) draws at once.
        warmLocalSheet(window, "connect");
        if (!current || loadFailed) return;
        const load = finishedLoad(window.webContents.getTitle(), offline, mainStatus);
        offline = load === "offline";
        // A gateway page or the worker's offline page loads fine and is still not Polaris.
        if (offline || mainStatus >= 500) watch.failedLoad(null);
        if (load === "recovered") loadError = null;
        // A Polaris page on the usual address: whatever said it was not
        // answering is out of date, whoever reloaded it.
        if (!offline && !alternate && reconnectingTo === current) {
            stopReconnecting();
            loadError = null;
            closeConnect();
        }
        if (!offline) {
            // The icon the Polaris serves, for a page of it that never says (`app-icon.ts`).
            void learnServedIcon((url, init) => window.webContents.session.fetch(url, init), current);
            // Online on the usual address: learn, or refresh, where else it answers,
            // so the next outage - or a start without internet - can use it.
            if (!alternate) {
                failoverFor(current);
                // The page asks for its tickets as it starts; read them once it has.
                setTimeout(() => {
                    if (!window.isDestroyed() && !alternate) keepHandoffTickets(window);
                }, 5_000);
                // And again as the page renews them, for a window open for hours.
                if (!ticketReader) {
                    ticketReader = setInterval(() => {
                        if (window.isDestroyed()) {
                            clearInterval(ticketReader);
                            ticketReader = undefined;
                        } else if (!alternate && !offline) keepHandoffTickets(window);
                    }, 10 * 60_000);
                }
                if (!openPageWatcher) {
                    openPageWatcher = setInterval(() => {
                        if (window.isDestroyed()) {
                            clearInterval(openPageWatcher);
                            openPageWatcher = undefined;
                        } else if (!alternate && !offline && !failingOver) void moveOpenPage(window);
                    }, OPEN_PAGE_CHECK_MS);
                }
            }
            return;
        }
        if (failingOver) return;
        failingOver = true;
        const host = new URL(server() ?? current).host;
        void failOver(window, window.webContents.getURL()).then((outcome) => {
            failingOver = false;
            if (outcome === "moved" || window.isDestroyed()) return;
            // The worker answered for the server, so the address is right and
            // something is there: most often it is restarting for an update.
            loadError = describeOfflinePage(host);
            if (outcome === "untrusted") loadError = `${loadError} ${UNTRUSTED_WORDS}`;
            watch.failedLoad(loadError);
            reconnect();
        });
    });
    // The page's own title, with the words while on the alternate: the quiet sign of it.
    window.on("page-title-updated", (event, title) => {
        if (!alternate || !current) return;
        event.preventDefault();
        window.setTitle(titleWith(title, addressWords(current)));
    });
    window.on("closed", () => {
        if (main !== window) return;
        main = null;
        // The next window starts on the usual address and fails over again if it
        // has to, rather than inheriting an alternate nobody is watching.
        dropAlternate();
    });
}
function openConnect(settings: LocalSettingsState = { reason: null }): void {
    localSettings = settings;
    // Already open: put back, so the page reads the reason anew.
    if (sheet && !sheet.isDestroyed()) sheet.close();
    if (connect && !connect.isDestroyed()) {
        connect.show();
        connect.focus();
        connect.webContents.send(CHANNELS.connectShown);
        return;
    }
    // Over Polaris when it is on screen; a window of its own on the first run, or
    // when there is no Polaris window to lay it on.
    if (main && !main.isDestroyed() && main.isVisible()) {
        if (main.isMinimized()) main.restore();
        main.focus();
        const opened = openLocalSheet(main, "connect", () => {
            if (sheet === opened) sheet = null;
        });
        sheet = opened;
        return;
    }
    const window = openLocalWindow("connect", { title: "Polaris", width: 560, height: 560 });
    timeStartup(window);
    connect = window;
    window.on("closed", () => {
        if (connect === window) connect = null;
    });
}

/** How long the host is given to say whether it has Settings > This app. */
const SETTINGS_PROBE_MS = 4000;

/**
 * Ask the host, in the Polaris windows' session (their sign-in), whether it
 * has the screen at `path`, without following the redirect a signed-out
 * visit gets. Asked with no window open too: the session is the same.
 */
async function probeSettings(window: BrowserWindow | null, origin: string, path: string): Promise<SettingsProbe> {
    // No network at all: nothing to wait four seconds for.
    if (!net.isOnline()) return "unreachable";
    return readSettingsProbe(await probeStatus(window, origin, path));
}

/** The status the host answers for `path` in the windows' session; null when none came. */
async function probeStatus(window: BrowserWindow | null, origin: string, path: string): Promise<number | null> {
    try {
        const answer = await (window ? window.webContents.session : session.defaultSession).fetch(`${origin}${path}`, {
            method: "GET",
            redirect: "manual",
            credentials: "include",
            signal: AbortSignal.timeout(SETTINGS_PROBE_MS)
        });
        void answer.body?.cancel().catch(() => undefined);
        return answer.status;
    } catch {
        return null;
    }
}

/** The hosts seen with Settings > This app since the app started: a host does
 *  not lose a screen while it runs, so these are opened without asking again. */
const settingsHosts = new Set<string>();

/**
 * Whether the person signed in on the window may update the host: the host is
 * asked (`HOST_UPDATE_ACCESS_PATH`), so the answer is the check it enforces
 * itself. Only then does the hosts window offer the update.
 */
async function canUpdateHost(window: BrowserWindow | null, origin: string): Promise<boolean> {
    return readUpdateAccess(await probeStatus(window, origin, HOST_UPDATE_ACCESS_PATH));
}

/**
 * Open the app's settings where somebody asked for them - the tray, the app
 * menu, the launcher: the host's own Settings > This app in the Polaris window,
 * with its sidebar and search, whenever a host is known (`settingsRoute`),
 * opening the window when it was closed. Offline it is the same screen, kept by
 * the window's service worker. The app draws no settings of its own: on the
 * first run, before any host, it is the hosts window that adds one, and on a
 * host that answers that it has no such screen the hosts window says so, with
 * the update when this person may run it.
 */
/** The host's Downloads, where this app's version and updates are. */
const DOWNLOADS_PATH = "/account/downloads";

async function openSettings(place: SettingsPlace = "general"): Promise<void> {
    // A page that failed cannot draw its own settings: the app's screen instead.
    if (health?.watch.failure()) return openManage(place === "plugins" ? "plugins" : place === "hosts" ? "hosts" : "app");
    const page = main && !main.isDestroyed() ? main : null;
    const origin = current;
    const state = {
        origin,
        pageLoaded: Boolean(page && !page.webContents.isCrashed()),
        pageAnnounced: page !== null && settingsPage === page.webContents.id,
        probe: origin && settingsHosts.has(origin) ? ("present" as const) : null
    };
    let route = settingsRoute(place, state);
    if (route.kind === "probe" && origin) {
        const probe = await probeSettings(page, origin, route.path);
        // The host was changed, or the window closed, while it was asked.
        if (origin !== current || (page && page.isDestroyed())) return;
        if (probe === "present") settingsHosts.add(origin);
        route = settingsRoute(place, { ...state, probe });
    }
    if (route.kind === "probe" || !origin) route = { kind: "local", reason: null };
    if (route.kind === "local") return openHostsWindow(route.reason, page, origin);
    closeConnect();
    // No window - closed rather than kept in the tray: a new one opens there. A
    // crashed page is never "page", and loading an address gives it a new renderer.
    if (!page) {
        showPolaris(route.path);
        return;
    }
    if (page.isMinimized()) page.restore();
    page.show();
    page.focus();
    if (route.kind === "page") page.webContents.send(CHANNELS.appSettingsOpen, place);
    // `origin` is set here: without one the route is "local" and returned above.
    else if (origin) openInPage(page.webContents, `${origin}${route.path}`, origin);
}

/** The hosts window, and why it opened in place of the host's screen: with the
 *  update offered for a host older than it, when this person may run it. */
async function openHostsWindow(reason: LocalSettingsState["reason"], page: BrowserWindow | null, origin: string | null): Promise<void> {
    const canUpdate = reason === "outdated" && origin ? await canUpdateHost(page, origin) : false;
    openConnect({ reason, canUpdate });
}

/**
 * Hosts > Manage, the account menu's hosts, anything a Polaris page asks for
 * to manage the hosts: that page's own Settings > This app > Hosts when it said
 * it draws them (`hostsRoute`), and the hosts window, saying the host is older
 * than this app, for a page that did not.
 */
function manageHosts(sender: WebContents): void {
    const page = main && !main.isDestroyed() && main.webContents.id === sender.id ? main : null;
    if (hostsRoute({ pageLoaded: Boolean(page), pageHosts: page !== null && hostsPage === sender.id }) === "page" && page) {
        if (page.isMinimized()) page.restore();
        page.show();
        page.focus();
        sender.send(CHANNELS.appSettingsOpen, "hosts" satisfies SettingsPlace);
        return;
    }
    void openHostsWindow("outdated", page, current);
}

/**
 * The host's update page, asked for by the hosts window when the host is older
 * than Settings > This app: the Polaris window opens it, or "offline" when
 * there is no window or host to open it on.
 */
async function openOnHost(path: string): Promise<HostPageOutcome> {
    const page = main && !main.isDestroyed() ? main : null;
    const origin = current;
    if (!page || !origin || page.webContents.isCrashed()) return "offline";
    closeConnect();
    if (page.isMinimized()) page.restore();
    page.show();
    page.focus();
    openInPage(page.webContents, `${origin}${path}`, origin);
    return "opened";
}

/** Put the hosts window away, sheet or window. */
function closeConnect(): void {
    sheet?.close();
    connect?.close();
}

/**
 * `net.fetch` - the window's own session, so the same proxy and the same trust -
 * with a failure's whole text kept (`errorText`): the code a wrapped error keeps
 * on its cause is what says why, and losing it left only "Could not reach".
 */
function windowFetch(input: string, init?: RequestInit): Promise<Response> {
    // The access credential of an address reached by an access link, set here as
    // well as by the session's header hook, so no probe depends on which one runs.
    const access = ipAccessHeaderFor(input, ipAccessEntries());
    const sent = access ? { ...init, headers: { ...Object.fromEntries(new Headers(init?.headers).entries()), ...access } } : init;
    return net.fetch(input, sent).catch((caught: unknown) => {
        if (caught instanceof Error && caught.name === "AbortError") throw caught;
        throw new Error(errorText(caught));
    });
}

/** Every answer about an address, kept briefly so typing it again asks nothing. */
const serverCheck = createServerCheck(windowFetch);

/** The usual address being asked again, while the window is on the worker's
 *  offline page or the servers window says why it is not open; else null. */
let reconnectingTo: string | null = null;
const reconnector = createReconnector({
    answers: async () => {
        const origin = reconnectingTo;
        if (!origin || origin !== current) return false;
        const verdict = await probeServer(origin, undefined, windowFetch, RECONNECT_PROBE_MS);
        return verdict.kind === "polaris";
    },
    back: () => backOnline()
});

/** Ask the usual address again on a backoff until it answers. One failed load or
 *  check is never the last word. */
function reconnect(): void {
    if (!current) return;
    if (reconnectingTo !== current) reconnector.stop();
    reconnectingTo = current;
    reconnector.start();
}

function stopReconnecting(): void {
    reconnectingTo = null;
    reconnector.stop();
}

/** The usual address answers again: Polaris back in its window, the error gone. */
function backOnline(): void {
    const origin = reconnectingTo;
    reconnectingTo = null;
    if (!origin || origin !== current) return;
    loadError = null;
    if (main && !main.isDestroyed()) {
        closeConnect();
        // A window on a proven alternate is fine where it is; its own recheck brings it back.
        if (!alternate) moveTo(main, null);
        return;
    }
    showPolarisFromList();
}

/** Polaris in place of the servers window, which stays until Polaris is on
 *  screen (`closeOnceShown`, BUG-0005). */
function showPolarisFromList(): void {
    // Picked by hand: a start at login kept minimized does not hide it.
    startHidden = false;
    showPolaris();
    closeOnceShown(main, closeConnect);
}
/** The one live check in flight; a newer address cancels it. */
let checking: AbortController | null = null;

/** What the servers window says about an address: the verdict, in words. */
function verdictWords(verdict: ServerVerdict, origin: string): string {
    const host = new URL(origin).host;
    if (verdict.kind === "unreachable") return describeNetError(netErrorCode(verdict.cause ?? ""), host);
    return describeVerdict(verdict, host);
}

/**
 * The sentence for an address that is a Polaris already listed under another
 * name, or null. Asked for a Polaris that answered, and for an address whose
 * certificate this computer does not trust - the usual reason a local name of
 * the same Polaris fails - before that certificate is what gets said.
 */
async function alreadyListed(origin: string, verdict: ServerVerdict): Promise<string | null> {
    const untrusted = verdict.kind === "unreachable" && isCertificateError(netErrorCode(verdict.cause ?? ""));
    if (verdict.kind !== "polaris" && !untrusted) return null;
    const saved = savedServers();
    if (saved.some((server) => server.origin === origin)) return null;
    const same = await sameInstanceAs(origin, saved, untrusted).catch(() => null);
    const row = same ? listServers(saved, current).find((server) => server.origin === same) : undefined;
    return row ? sameInstanceWords(row) : null;
}

/** Whether an address is a Polaris that can be opened now, and if not, why. */
async function probe(origin: string): Promise<string | null> {
    let verdict = await serverCheck.check(origin);
    // Not reached once is often a blip - a restart, a network waking up - so it
    // is asked once more, uncached, before it is said.
    if (verdict.kind === "unreachable") verdict = await probeServer(origin, undefined, windowFetch);
    const listed = await alreadyListed(origin, verdict);
    if (listed) return listed;
    return verdict.kind === "polaris" ? null : verdictWords(verdict, origin);
}

/** The servers window asking about the address in its field while it is typed. */
async function connectCheck(typed: unknown): Promise<AddressCheck> {
    const link = await fromAccessLink(typed);
    if (link.error) return { ok: false, message: link.error };
    const raw = link.raw;
    const parsed = serverAddressSchema.safeParse(typeof raw === "string" ? raw : "");
    if (!parsed.success) return { ok: false, message: parsed.error.issues[0]?.message ?? "That is not an address." };
    checking?.abort();
    const controller = new AbortController();
    checking = controller;
    try {
        const verdict = await serverCheck.check(parsed.data, controller.signal);
        const listed = await alreadyListed(parsed.data, verdict);
        if (controller.signal.aborted) return { ok: false, message: null };
        if (listed) return { ok: false, message: listed };
        return { ok: verdict.kind === "polaris", message: verdictWords(verdict, parsed.data) };
    } catch {
        return { ok: false, message: null };
    } finally {
        if (checking === controller) checking = null;
    }
}

/** Back in the focused Polaris window, never onto a page that is not the Polaris
 *  (see `backIndex`). */
function goBack(): void {
    const contents = BrowserWindow.getFocusedWindow()?.webContents;
    const origin = server();
    if (!contents || !origin || kindOf(contents) !== "polaris") return;
    const history = contents.navigationHistory;
    const urls = history.getAllEntries().map((entry) => entry.url);
    const index = backIndex(urls, history.getActiveIndex(), origin);
    if (index !== null) history.goToIndex(index);
}

async function connectSubmit(typed: unknown, typedName = ""): Promise<Outcome> {
    const link = await fromAccessLink(typed);
    if (link.error) return { ok: false, error: link.error };
    const raw = link.raw;
    const parsed = serverAddressSchema.safeParse(typeof raw === "string" ? raw : "");
    if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "That is not an address." };
    const name = normalizeServerName(typedName);
    if (name && name.length > SERVER_NAME_MAX) return { ok: false, error: `Use at most ${SERVER_NAME_MAX} characters.` };
    const origin = parsed.data;
    const problem = await probe(origin);
    if (problem) return { ok: false, error: problem };

    setServerAddress(origin);
    if (name) setSavedServers(renameServer(savedServers(), origin, name));
    openServer(origin);
    return { ok: true };
}

/**
 * A host added from Settings > This app > Hosts: the same checks as one typed in
 * the hosts window, then kept on the list. The windows stay where they are, on
 * the page that asked; Switch opens it.
 */
async function addServer(typed: unknown, typedName = ""): Promise<Outcome> {
    const link = await fromAccessLink(typed);
    if (link.error) return { ok: false, error: link.error };
    const raw = link.raw;
    const parsed = serverAddressSchema.safeParse(typeof raw === "string" ? raw : "");
    if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "That is not an address." };
    const name = normalizeServerName(typedName);
    if (name && name.length > SERVER_NAME_MAX) return { ok: false, error: `Use at most ${SERVER_NAME_MAX} characters.` };
    const origin = parsed.data;
    const taken = servers().find((server) => sameHost(server.origin, origin));
    if (taken) return { ok: false, error: `Already on your list as ${describeServer(taken)}.` };
    const problem = await probe(origin);
    if (problem) return { ok: false, error: problem };
    setSavedServers(renameServer(withServer(savedServers(), origin), origin, name));
    refreshMenu();
    return { ok: true };
}

/** Whether a listed host answers as a Polaris now; not asked with no network at all. */
async function hostStatus(origin: string): Promise<HostStatus> {
    if (!net.isOnline()) return "unknown";
    const verdict = await serverCheck.check(origin).catch(() => null);
    return verdict?.kind === "polaris" ? "online" : "offline";
}

/** Access link tokens already exchanged this run, so a check while typing and the
 *  submit that follows exchange the link once. */
const redeemedLinks = new Set<string>();

/**
 * Text that may be an access link (`shared/access-link`): exchanged for the
 * credential, then read as its address. Anything else is handed back as typed.
 */
async function fromAccessLink(typed: unknown): Promise<{ readonly raw: unknown; readonly error?: string; }> {
    const link = typeof typed === "string" ? parseAccessLink(typed) : null;
    if (!link) return { raw: typed };
    if (redeemedLinks.has(link.token) && ipAccessEntries()[link.origin]) return { raw: link.origin };
    const error = await redeemAccessLink(link);
    if (error) return { raw: typed, error };
    redeemedLinks.add(link.token);
    return { raw: link.origin };
}

/** Exchange the link's token for the credential and keep it. The words to show when that failed, else null. */
async function redeemAccessLink(link: AccessLink): Promise<string | null> {
    const before = ipAccessEntries()[link.origin];
    const ca = link.ca ?? before?.ca ?? null;
    const restore = () => (before ? keepIpAccess(link.origin, before) : forgetIpAccess(link.origin));
    // The token rides in the header for this one call: it is what lets the edge pass it.
    keepIpAccess(link.origin, { credential: link.token, ca });
    serverCheck.forget(link.origin);
    try {
        const response = await windowFetch(`${link.origin}${IP_ACCESS_PATH}`, {
            method: "POST",
            headers: { "content-type": "application/json", accept: "application/json" },
            body: JSON.stringify({ token: link.token }),
            signal: AbortSignal.timeout(10_000)
        });
        const body: unknown = await response.json().catch(() => null);
        const reply = redeemReplySchema.safeParse(body);
        if (response.ok && reply.success) {
            keepIpAccess(link.origin, { credential: reply.data.credential, ca });
            serverCheck.forget(link.origin);
            return null;
        }
        restore();
        const said = (body as { error?: unknown; } | null)?.error;
        return typeof said === "string" && said ? said.slice(0, 200) : "That access link did not open this Polaris. Ask an administrator for a new one.";
    } catch (caught) {
        restore();
        const code = netErrorCode(errorText(caught));
        return isCertificateError(code)
            ? `${new URL(link.origin).host} answered with a certificate this link does not vouch for. Ask an administrator for a new access link.`
            : `Could not reach ${new URL(link.origin).host}. Check the address and try again.`;
    }
}

/** Domains already offered this run, so opening the same server again does not repeat it. */
const offeredDomains = new Set<string>();

/**
 * A server reached by its bare public IP that has a domain now: offered as a
 * notice, and moved to in one click (`moveToDomain`).
 */
async function offerDomain(origin: string): Promise<void> {
    if (!ipAccessEntries()[origin]) return;
    const reply = await windowFetch(`${origin}${IP_ACCESS_PATH}`, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(10_000) }).catch(() => null);
    const parsed = domainReplySchema.safeParse(reply?.ok ? await reply.json().catch(() => null) : null);
    const target = parsed.success ? domainToOffer(origin, parsed.data.domain) : null;
    if (!target || offeredDomains.has(target)) return;
    offeredDomains.add(target);
    const move = () => void moveToDomain(origin, target);
    showNotice({
        title: `This Polaris now has a domain: ${new URL(target).host}`,
        body: "Click to switch to it. It has a trusted certificate; you sign in again there.",
        tag: "polaris-domain",
        actions: [{ id: "switch", text: "Switch" }],
        onAction: move,
        onClick: move
    });
}

/** Replace a server's saved address with its domain, keeping its name, and open it there when it is the one in use. */
async function moveToDomain(from: string, to: string): Promise<void> {
    const verdict = await probeServer(to, undefined, windowFetch).catch(() => null);
    if (verdict?.kind !== "polaris") {
        showNotice({ title: `${new URL(to).host} is not answering as this Polaris yet`, body: "The address stays as it is. Try again later.", tag: "polaris-domain" });
        offeredDomains.delete(to);
        return;
    }
    const name = savedServers().find((server) => server.origin === from)?.name ?? null;
    const inUse = from === current;
    if (inUse) setServerAddress(to);
    setSavedServers(replaceServer(savedServers(), from, to, name));
    if (inUse) openServer(to);
    else refreshMenu();
}
/** Put the windows on a server already kept as the one in use. */
function openServer(origin: string): void {
    // Opened afresh: whether its page still fails is found out again.
    broken.delete(origin);
    if (origin !== current) leaveServer();
    stopReconnecting();
    dropAlternate();
    current = origin;
    handoffTickets = null;
    void runner().use(origin);
    loadError = null;
    refreshMenu();
    showPolarisFromList();
    void offerDomain(origin);
}

/** A row edited: its name, and its address if that changed. A new address must be
 *  a Polaris and not already listed; the host in use moves its windows with it. */
async function editServer(origin: string, typed: string, typedName: string): Promise<Outcome> {
    const saved = savedServers();
    if (!saved.some((server) => server.origin === origin)) return { ok: false, error: "That host is not on the list any more." };
    const link = await fromAccessLink(typed);
    if (link.error) return { ok: false, error: link.error };
    const parsed = serverAddressSchema.safeParse(link.raw);
    if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "That is not an address." };
    const next = parsed.data;
    if (next === origin) return nameServer(origin, typedName);
    const name = normalizeServerName(typedName);
    if (name && name.length > SERVER_NAME_MAX) return { ok: false, error: `Use at most ${SERVER_NAME_MAX} characters.` };
    const taken = servers().find((server) => server.origin !== origin && sameHost(server.origin, next));
    if (taken) return { ok: false, error: `Already on your list as ${describeServer(taken)}.` };
    const problem = await probe(next);
    if (problem) return { ok: false, error: problem };
    const inUse = origin === current;
    // The address in use first, so the list kept next never puts the old one back.
    if (inUse) setServerAddress(next);
    setSavedServers(replaceServer(savedServers(), origin, next, name));
    if (inUse) openServer(next);
    else refreshMenu();
    return { ok: true };
}

/** Every window on the instance in use goes: none of them may stay open on an
 *  origin the navigation rules no longer allow. */
function leaveServer(): void {
    stopReconnecting();
    sheet?.close();
    main = null;
    for (const window of BrowserWindow.getAllWindows()) if (window !== connect && window !== manage) window.close();
}

function servers() {
    return listServers(savedServers(), current);
}

/** Open a server from the list. The same door as typing its address, so it is
 *  probed first and an unreachable one says why instead of opening a blank window. */
function switchServer(origin: string): Promise<Outcome> {
    if (!savedServers().some((server) => server.origin === origin)) {
        return Promise.resolve({ ok: false, error: "That host is not on the list any more." });
    }
    return connectSubmit(origin);
}

/** Open a server from the list, and if that fails, say why in the servers window. */
async function switchOrSayWhy(origin: string): Promise<boolean> {
    const outcome = await switchServer(origin);
    if (outcome.ok) return true;
    loadError = outcome.error;
    openConnect();
    return false;
}

/** The kept list as the transfer reads and writes it. */
const hostStore: hostTransfer.HostStore = {
    saved: () => savedServers(),
    keep: (servers) => {
        setSavedServers(servers);
        refreshMenu();
    }
};

function nameServer(origin: string, typed: string): Outcome {
    const name = normalizeServerName(typed);
    if (name && name.length > SERVER_NAME_MAX) return { ok: false, error: `Use at most ${SERVER_NAME_MAX} characters.` };
    setSavedServers(renameServer(savedServers(), origin, name));
    refreshMenu();
    return { ok: true };
}

/** Take a server off the list. Removing the one in use closes its windows and
 *  leaves the list open to pick another; its sign-in is not touched. */
function removeServer(origin: string): Outcome {
    if (origin === current) {
        // Every window of that host goes, the page that asked included, so the
        // list comes back in a window of its own to pick another.
        setServerAddress(null);
        current = null;
        handoffTickets = null;
        forgetHandoffTickets();
        void runner().use(null);
        dropAlternate();
        leaveServer();
        openConnect();
    }
    setSavedServers(withoutServer(savedServers(), origin));
    refreshMenu();
    return { ok: true };
}

// --- The app's own screens: nothing in them depends on a host's page -----------

let manage: BrowserWindow | null = null;
let health: PageHealth | null = null;
let manageSection: ManageSection = "hosts";
/** Hosts whose page failed here and has not come back. */
const broken = new Set<string>();

function tellOwnScreens(): void {
    for (const contents of webContents.getAllWebContents()) {
        if (contents.isDestroyed()) continue;
        const kind = kindOf(contents);
        if (kind === "manage") contents.send(CHANNELS.manageChanged);
        else if (kind === "recovery") contents.send(CHANNELS.recoveryChanged);
    }
}

function openManage(section: ManageSection = "hosts"): void {
    manageSection = section;
    if (manage && !manage.isDestroyed()) {
        if (manage.isMinimized()) manage.restore();
        manage.show();
        manage.focus();
        manage.webContents.send(CHANNELS.manageChanged);
        return;
    }
    const window = openLocalWindow("manage", { title: "Manage Polaris", width: 720, height: 680 });
    manage = window;
    window.on("closed", () => {
        if (manage === window) manage = null;
    });
}

/** Copy the diagnostics (they hold no addresses or names) and open a new report to paste them into. */
async function sendReport(): Promise<void> {
    await copyDiagnostics();
    openExternal(REPORT_URL);
}

function recoveryState(): RecoveryState | null {
    const failure = health?.watch.failure();
    if (!failure) return null;
    const words = recoveryWords(app.getLocale());
    const listed = servers();
    const active = listed.find((row) => row.active);
    return {
        title: words.titles[failure.kind],
        detail: words.details[failure.kind],
        note: [active ? describeServer(active) : "", failure.detail].filter(Boolean).join(" - "),
        canWait: failure.kind === "hung",
        servers: listed.filter((row) => !row.active).map((row) => ({ origin: row.origin, label: describeServer(row) })),
        words
    };
}

async function recoveryAct(action: RecoveryAction): Promise<Outcome> {
    switch (action.kind) {
        case "reload":
            health?.reload();
            break;
        case "wait":
            health?.watch.dismiss();
            break;
        case "browser":
            if (current) openExternal(current);
            break;
        case "manage":
            openManage("hosts");
            break;
        case "plugins":
            openManage("plugins");
            break;
        case "report":
            await sendReport();
            break;
        case "switch":
            return switchServer(action.origin);
    }
    return { ok: true };
}

let menuUpdate: MenuUpdate | undefined;
let menuActions: MenuActions | null = null;

function refreshMenu(): void {
    if (!menuActions) return;
    installMenu(menuActions, menuUpdate, servers());
    installTray(appItems(menuActions, menuUpdate, servers()), () => showPolaris());
}

/** Whether this run uses the graphics card, as read when it started. */
let accelerated = true;

function start(): void {
    // Before any handler is registered: a handler holding the main process for a
    // second or more is written to perf.log with its channel.
    watchIpc(ipcMain, (channel, ms) => {
        console.warn(`polaris: IPC handler ${channelLabel(channel)} held the main process for ${ms} ms`);
        perfEvent("ipc-slow", { channel: channelLabel(channel), ms });
    });
    // Windows reports a window behind a full-screen game as gone, and Chromium then
    // starves it, along with the call inside.
    //
    // WebRtcHideLocalIpsWithMdns makes a call answer mDNS for its own local
    // addresses, which opens UDP 5353 on every interface the moment a call
    // starts. Windows asks to let that through the firewall, and asks again
    // after every update, because each version runs from its own app-<version>
    // folder and the firewall remembers a program by its path. The names only
    // hide this computer's LAN address from the page making the call, and that
    // page is the Polaris this app was set up for.
    // One switch, both features: a second --disable-features replaces the first.
    app.commandLine.appendSwitch("disable-features", "CalculateNativeWinOcclusion,WebRtcHideLocalIpsWithMdns");
    app.commandLine.appendSwitch("disable-renderer-backgrounding");
    app.commandLine.appendSwitch("disable-backgrounding-occluded-windows");
    // Electron takes this only before the app is ready, so a change waits for a restart.
    accelerated = settings.hardwareAcceleration();
    if (!accelerated) app.disableHardwareAcceleration();
    current = serverAddress();
    // Whether this run is the app restarting itself, with the calls it carries:
    // read once, before anything can restart again; handed to the pages once.
    loadRelaunch();
    startedByLogin = startedAtLogin(process.argv);
    startHidden = startedByLogin && (settings.toggle("startMinimized") || process.argv.includes(RESTART_HIDDEN_ARG));

    registerPluginViewScheme();
    app.on("browser-window-created", (_event, window) => hideMenuBar(window));

    app.on("web-contents-created", (_event, contents) => {
        contents.on("will-attach-webview", (event) => event.preventDefault());
        installContextMenu(contents);
    });

    app.whenReady().then(() => {
        markStartup("ready");
        startPerfWatch(accelerated);
        // A start whose first window never draws still leaves its line.
        setTimeout(() => void writeStartupLog(startupLogPath(), app.getVersion(), startedByLogin), 120_000).unref();
        // The season's icon from the last launch, before any window or the tray is up.
        restoreAppIcon();
        // The tray icon first: on a sign-in that is all a start in the tray shows, and
        // nothing below needs to have run for its menu to work.
        const menu: MenuActions = {
            changeServer: () => void openSettings(),
            manageHosts: () => void openSettings("hosts"),
            manageApp: () => openManage(),
            switchServer: (origin) => void switchOrSayWhy(origin),
            back: goBack,
            reload: () => BrowserWindow.getFocusedWindow()?.webContents.reload(),
            forgetApiKey: () => {
                if (current) dropApiKey(current);
                void dialog.showMessageBox({
                    type: "info",
                    message: "The saved API key was removed from this computer.",
                    detail: "It still works until it is revoked in Polaris, under Account > API keys."
                });
            },
            openApiKeys: () => showPolaris("/account/api-keys"),
            getHelp: () => openHelp(),
            // In the dashboard's own dialog when there is a Polaris to show it,
            // in a window of its own when there is not.
            installOnTv: () => (current && !loadError ? showPolaris("/account/downloads?tv=install") : openTvInstall()),
            openInBrowser: () => {
                if (current) openExternal(current);
            },
            copyDiagnostics: () => void copyDiagnostics(),
            copyDiagnosticsLabel: recoveryWords(app.getLocale()).copy
        };
        menuActions = menu;
        refreshMenu();
        markStartup("tray");
        // This computer runs Polar Code sessions for the Polaris in use, once paired.
        void runner().use(current);
        // Something that may mean the server can be reached now: ask at once rather
        // than waiting out the backoff.
        powerMonitor.on("resume", () => reconnector.nudge());
        powerMonitor.on("unlock-screen", () => reconnector.nudge());
        app.on("browser-window-focus", () => reconnector.nudge());
        if (process.platform === "win32" && !app.isPackaged) app.setAppUserModelId(process.execPath);
        // Every start: the app's folder moves with each version, and the setting has
        // to reach installs from before it existed.
        void setOpenAtLogin(settings.openAtLogin());
        if (app.isPackaged) {
            app.setAsDefaultProtocolClient(DEEP_LINK_SCHEME);
            // One of the apps Windows offers for mailto links; macOS and Linux
            // read that from the bundle and the desktop entry instead.
            void registerMailHandler(process.execPath);
        }

        // The same Polaris's own local certificate, on its other addresses only and
        // only when it chains to the CA learned over the usual address; every other
        // verification keeps Chromium's verdict. The default session carries both
        // the failover's proof (`net.fetch`) and the main window, so the proof and
        // the page it unlocks see the same rule.
        // An address reached by an access link (`shared/access-link`) gets the same
        // check against the CA the link named, on that address only.
        const trustKnownAddresses = (target: Electron.Session) => target.setCertificateVerifyProc((request, callback) => {
            if (request.errorCode !== AUTHORITY_INVALID) {
                callback(USE_CHROMIUM);
                return;
            }
            let verdict = USE_CHROMIUM;
            try {
                if (current) verdict = verifyDecision(request, pinScope(current, instanceRecordFor(current)));
                if (verdict === USE_CHROMIUM) verdict = verifyDecision(request, ipAccessPinScope(request.hostname, ipAccessEntries()));
            } catch {
                // Anything unexpected keeps Chromium's own verdict.
            }
            callback(verdict);
        });
        trustKnownAddresses(session.defaultSession);
        session.defaultSession.setPermissionRequestHandler((_contents, permission, callback, details) => {
            callback(allowPermission(permission, details.requestingUrl, server()));
        });
        session.defaultSession.setPermissionCheckHandler(
            (_contents, permission, requestingOrigin) => allowPermission(permission, requestingOrigin, server())
        );

        // Which computer this is, to the active server only, so its sessions
        // list can group this app with the other Polaris apps on the machine.
        // And an access credential to an address reached by an access link.
        installDeviceHeaders(session.defaultSession, server, (url) => ipAccessHeaderFor(url, ipAccessEntries()));
        startSupport({
            server,
            prepare: (partition) => {
                trustKnownAddresses(partition);
                installDeviceHeaders(partition, server, (url) => ipAccessHeaderFor(url, ipAccessEntries()));
            },
            running: setTrayHelping,
            show: showPolaris,
            addresses: () => (current ? (instanceRecordFor(current)?.addresses ?? []) : [])
        });
        // Hospitality's receipt printers: the USB and serial choosers, for this Polaris only.
        installDeviceChoosers(session.defaultSession, server);
        // Lets the browser extension on this computer prove it runs here, so the
        // sessions list groups it with this app (native-host/service.ts).
        startNativeHost({ primary: () => current, server });

        launcher.startLauncher({ server, showPolaris, plugins: () => pluginShortcutsNow().installed, pluginsSnapshot: pluginsSnapshotNow });
        // Device plugins start after the window, never before it: with none
        // installed this reads one small file and starts nothing.
        setTimeout(() => startDevicePlugins((path) => showPolaris(path), () => {
            const game = games.running();
            return game ? [game.key] : [];
        }, server), 3_000).unref();
        const preferences = () => {
            const hardwareAcceleration = settings.hardwareAcceleration();
            return {
                openAtLogin: settings.openAtLogin(),
                hardwareAcceleration,
                restartPending: hardwareAcceleration !== accelerated,
                minimizeToTray: settings.toggle("minimizeToTray"),
                startMinimized: settings.toggle("startMinimized"),
                voiceWidget: settings.toggle("voiceWidget"),
                voiceWidgetGameOnly: settings.toggle("voiceWidgetGameOnly"),
                overlayQuickActions: settings.toggle("overlayQuickActions"),
                overlayClickable: settings.toggle("overlayClickable"),
                voiceWidgetPinned: settings.toggle("voiceWidgetPinned"),
                voiceWidgetLook: settings.voiceWidgetLook(),
                launcher: settings.toggle("launcher"),
                launcherClipboard: settings.toggle("launcherClipboard"),
                launcherGameMode: settings.toggle("launcherGameMode"),
                launcherClipboardKeep: settings.launcherClipboardKeep(),
                launcherClipboardPersists: launcher.clipboardPersists(),
                launcherEngine: settings.launcherEngine(),
                updateAutomatically: settings.toggle("updateAutomatically"),
                version: app.getVersion()
            };
        };
        const openAtLogin = async (open: boolean) => {
            if (!(await setOpenAtLogin(open))) return false;
            settings.rememberOpenAtLogin(open);
            return true;
        };
        const setHardwareAcceleration = (on: boolean) => {
            settings.rememberHardwareAcceleration(on);
            return true;
        };
        const setToggle = (name: PreferenceToggle, on: boolean) => {
            settings.rememberToggle(name, on);
            refreshVoiceWidget();
            if (name === "launcher" || name === "launcherClipboard" || name === "launcherGameMode") launcher.followLauncherSettings();
            return true;
        };
        const restartApp = (): Outcome => {
            if (pushRunning()) return { ok: false, error: "A push is still running. Restart once it finishes." };
            const appImage = process.env.APPIMAGE;
            markRelaunch("relaunch");
            app.relaunch(appImage ? { execPath: appImage, args: process.argv.slice(1) } : undefined);
            app.exit(0);
            return { ok: true };
        };
        const checkUpdates = () =>
            updateWatch?.checkNow() ??
            Promise.resolve({ kind: "failed", reason: "Polaris is still starting. Try again in a moment." } as const);
        const manageHost: ManageHost = {
            state: () => {
                const start = serverAddress();
                return {
                    servers: servers().map((row) => ({ ...row, isDefault: row.origin === start })),
                    version: app.getVersion(),
                    updateReady: updates.current()?.version ?? null,
                    preferences: preferences(),
                    section: manageSection
                };
            },
            health: async (origin) => (broken.has(origin) ? "broken" : hostStatus(origin)),
            add: addServer,
            edit: editServer,
            remove: removeServer,
            open: switchServer,
            makeDefault: (origin) => {
                setServerAddress(origin);
                return { ok: true };
            },
            browser: (origin) => openExternal(origin),
            toggle: setToggle,
            openAtLogin,
            hardwareAcceleration: setHardwareAcceleration,
            restart: restartApp,
            checkUpdates,
            installUpdate: () => updates.install(),
            report: sendReport,
            diagnostics: copyDiagnostics,
            pluginLog: pluginLogTail
        };
        registerIpc({
            manage: manageHost,
            openManage: () => openManage(),
            recoveryState,
            recoveryAct,
            server,
            signInInBrowser,
            showPolaris,
            runningGame: () => games.running(),
            playingTrack: () => music.playing(),
            isReporter: (sender) => Boolean(main && !main.isDestroyed() && main.webContents === sender),
            setCustomGames: (list) => games.setCustomGames(list),
            connectState: () => ({ address: current, error: loadError, servers: servers(), settings: localSettings }),
            openOnHost,
            preferences,
            setOpenAtLogin: openAtLogin,
            setHardwareAcceleration,
            setToggle,
            relaunch: restartApp,
            connectSubmit,
            connectCheck,
            switchServer,
            editServer,
            removeServer,
            addServer,
            hostStatus,
            hosts: {
                link: () => hostTransfer.hostsLink(hostStore),
                copy: () => hostTransfer.copyHosts(hostStore),
                exportFile: (parent) => hostTransfer.saveHostsFile(hostStore, parent),
                importFile: (parent) => hostTransfer.importHostsFile(hostStore, parent),
                take: (text) => hostTransfer.importHosts(hostStore, text)
            },
            closeConnect,
            manageHosts,
            settingsAnnounced: (sender, hosts) => {
                if (!main || main.isDestroyed() || sender.id !== main.webContents.id) return;
                settingsPage = sender.id;
                hostsPage = hosts ? sender.id : null;
                if (current) settingsHosts.add(current);
            },
            updates,
            relaunched,
            holdCall,
            checkUpdates
        });

        installScreenShare(server);
        // The game watcher's helper refused its start twice: said once, with the guide (BUG-0398).
        onSpawnDenied(() => void showNotice(antivirusNotice("programs", { guide: () => openExternal(antivirusHelpUrl(app.getLocale())) })));
        games.start();
        music.start();

        /**
         * Where an update is fetched: Downloads on the host, which shows this
         * app's version, the download's progress and its restart; the release
         * page only when there is no host page to open it on.
         */
        const openDownloads = (update: Update) =>
            current && !loadError ? showPolaris(DOWNLOADS_PATH) : openExternal(update.page);
        const announce = (update: Update) => {
            const open = () => openDownloads(update);
            // The window in front draws the restart button itself: no notice
            // on top of it. A page that does not (an older Polaris, the address
            // form) gets the notice, as do the other windows' pages through the
            // button they draw.
            if (!updates.needsNotice(update, frontPage())) return;
            // Told already, by the notice that it did not install.
            if (!update.restart && update.version === didNotInstall) return;
            showNotice(
                update.restart
                    ? {
                          title: `Polaris ${update.version} is installed`,
                          body: "It opens the next time Polaris starts. Click to restart now.",
                          tag: "desktop-update",
                          onClick: update.restart
                      }
                    : {
                          title: `Polaris ${update.version} is available`,
                          body:
                              process.platform === "win32"
                                  ? "Open its download page from here or from the Polaris icon in the taskbar."
                                  : process.platform === "linux"
                                    ? "Open its download page from here or from the Help menu, which Alt opens."
                                    : "Open its download page from here or from the Help menu.",
                          tag: "desktop-update",
                          onClick: open
                      }
            );
        };
        /** The version Squirrel failed to apply, announced with the antivirus guide. */
        let didNotInstall: string | null = null;
        const notInstalled = (update: Update) => {
            didNotInstall = update.version;
            showNotice(
                antivirusNotice(
                    "update",
                    {
                        guide: () => openExternal(antivirusHelpUrl(app.getLocale())),
                        page: () => openExternal(update.page),
                        retry: () => void updateWatch?.retry()
                    },
                    update.version
                )
            );
        };
        /**
         * The restart the menu and the notice offer. It goes through the same
         * state as the page's button, so a press that could not restart says
         * why on a notice that tries again, instead of leaving the app as it
         * was with nothing on screen.
         */
        const restartFromApp = (update: Update) => () => {
            keepHiddenOnRestart(false);
            const outcome = updates.install();
            if (outcome.ok) return;
            showNotice({
                title: `Polaris ${update.version} did not restart`,
                body: `${outcome.error} Click to try again.`,
                tag: "desktop-update",
                onClick: restartFromApp(update)
            });
        };
        /** While a start waits on its update, what was found is announced once the window is up. */
        let launching = false;
        let pendingAnnounce: Update | null = null;
        const onFound = (found: Update) => {
            updates.found(found);
            // What the menu and the notice press: never a throw out of a click.
            const update: Update = found.restart ? { ...found, restart: restartFromApp(found) } : found;
            menuUpdate = {
                version: update.version,
                open: () => openDownloads(update),
                ...(update.restart ? { restart: update.restart } : {})
            };
            refreshMenu();
            if (launching) pendingAnnounce = update;
            else announce(update);
        };
        app.on("activate", () => {
            if (launching) return;
            // A window kept in the tray is still a window: the Dock brings it back.
            if (main && !main.isDestroyed() && !main.isVisible()) showPolaris();
            else if (BrowserWindow.getAllWindows().length === 0) showOpening();
        });
        if (!settings.toggle("updateAutomatically")) {
            // The app opens at once; the release check answers in the background.
            updateWatch = openBeforeChecking({ open: showOpening, check: () => watchForUpdates(onFound, notInstalled) });
        } else {
            // A newer version installs before anything opens; at login, without a splash.
            launching = true;
            const silent = startHidden;
            const splash = silent ? null : openLaunchSplash();
            let opened = false;
            const openCurrent = () => {
                if (opened) return;
                opened = true;
                launching = false;
                keepHiddenOnRestart(false);
                showOpening();
                splash?.close();
                const pending = pendingAnnounce;
                pendingAnnounce = null;
                if (pending) announce(pending);
            };
            const watch = watchForUpdates(onFound, notInstalled);
            updateWatch = watch;
            decideAtLaunch({
                installing: watch.installing,
                installed: watch.installed,
                onPhase: (phase) => {
                    splash?.show(phase);
                    trace("launch-phase", { phase: phase.kind, silent });
                }
            })
                .then((decision) => {
                    trace("launch-decision", { decision, silent });
                    if (decision !== "restart") return openCurrent();
                    keepHiddenOnRestart(silent);
                    if (!updates.install().ok) {
                        trace("launch-restart-failed");
                        return openCurrent();
                    }
                    // A restart that never ended this process (a canceled quit) still opens the app.
                    setTimeout(openCurrent, RESTART_BEFORE_OPENING_MS);
                })
                .catch((error: unknown) => {
                    console.error("[update]", error);
                    trace("launch-error");
                    openCurrent();
                });
        }
        /**
         * A downloaded update applies by itself once no window has been on
         * screen for a while and nothing would be cut: a call, a shared
         * screen, a remote desktop, a push, or a page with a draft or upload.
         */
        let lastActiveAt = Date.now();
        setInterval(() => {
            const looked = BrowserWindow.getAllWindows().some((window) => !window.isDestroyed() && (window.isFocused() || (window.isVisible() && !window.isMinimized())));
            if (looked || launching) lastActiveAt = Date.now();
            if (!settings.toggle("updateAutomatically")) return;
            const apply = safeToApply({
                now: Date.now(),
                lastActiveAt,
                ready: updates.current() !== null,
                call: anyCallHeld(),
                sharing: sharedSource() !== null || supportActive(),
                remoteDesktop: remoteDesktopsOpen() > 0,
                pushing: pushRunning(),
                pageBusy: anyPageBusy()
            });
            if (!apply) return;
            trace("idle-apply");
            // Nobody was looking: it comes back the way it was, in the tray.
            keepHiddenOnRestart(true);
            if (!updates.install().ok) keepHiddenOnRestart(false);
        }, 60_000).unref();
    });

    app.on("second-instance", (_event, argv) => {
        const signIn = browserSignIn.signInLinkIn(argv);
        if (signIn) return finishSignIn(signIn);
        const help = helpLinkIn(argv);
        if (help) return arriveHelp(help);
        const link = startedFor(argv);
        if (link) deepLinks.arrive(link);
        if (!link) showPolaris();
    });
    app.on("open-url", (event, url) => {
        event.preventDefault();
        const signIn = browserSignIn.readSignInLink(url);
        if (signIn) return finishSignIn(signIn);
        const help = helpLinkIn([url]);
        if (help) return arriveHelp(help);
        const mail = mailtoPath(url);
        const link = readDeepLink(url) ?? (mail ? { server: null, path: mail } : null);
        if (link) deepLinks.arrive(link);
    });

    app.on("window-all-closed", () => {
        if (process.platform !== "darwin") app.quit();
    });

    // Keys held system-wide are the operating system's until let go.
    app.on("will-quit", () => {
        stopDevicePlugins();
        void runner().use(null);
        runner().dispose();
        releaseCallHotkeys();
        closeVoiceWidget();
        launcher.stopLauncher();
    });

    // An update closes every window before it quits, and none may stay in the tray.
    autoUpdater.on("before-quit-for-update", () => {
        quitting = true;
    });

    let confirmedQuit = false;
    app.on("before-quit", (event) => {
        quitting = true;
        if (confirmedQuit || !pushRunning()) return;
        quitting = false;
        event.preventDefault();
        const choice = dialog.showMessageBoxSync({
            type: "warning",
            buttons: ["Keep pushing", "Quit"],
            defaultId: 0,
            cancelId: 0,
            message: "A push is still running.",
            detail: "Quitting stops the build or the upload. A deployment Polaris has already started carries on."
        });
        if (choice === 1) {
            confirmedQuit = true;
            app.quit();
        } else {
            // Not restarting after all: a later start is not this restart.
            cancelRelaunch();
        }
    });
}

if (!handledSquirrelEvent()) {
    if (app.requestSingleInstanceLock()) start();
    else app.quit();
}
