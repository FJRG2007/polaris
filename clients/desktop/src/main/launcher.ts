/**
 * The launcher: Polaris search from anywhere on the computer, opened with a
 * key held system-wide (Alt+Space unless somebody records another).
 *
 * Built to cost next to nothing while it waits, which is most of the time:
 * - The window is made, hidden, a few seconds after start (`WARM_DELAY_MS`)
 *   and kept: the first press only shows it, so it opens as fast as the
 *   second. Made on that press instead, the press waited for a probe of the
 *   instance, a new renderer and the whole `/launcher` page - seconds, every
 *   time it had been put away for a while. One hidden renderer is the price,
 *   paid only while the launcher is on; the key itself costs one OS
 *   registration.
 * - Nothing runs on a timer except the clipboard history, on unless somebody
 *   turns it off (see `watchClipboard` for why it has to look).
 * - A press only shows the window: what it searches (the index, the program
 *   list) is refreshed once, shortly after it is put away (`refreshSoon`),
 *   and its page is never throttled while hidden, so the first open after
 *   hours idle draws as smoothly as the second.
 * - Its preload carries a handful of calls and no shared bundle.
 *
 * The window shows the dashboard's own search: it loads the instance's
 * `/launcher` page (the very `CommandPalette` the header opens) in the main
 * window's session, so recents, results, logos and commands are the same ones,
 * and this module only adds what a browser cannot see - programs, the
 * clipboard, the web - as rows the palette draws after its own. A host from
 * before that page, or no session, answers 404 there; the window then draws
 * its own panel (`renderer/launcher.tsx`) from the rows below.
 * - Polaris's index is asked on open and kept for `INDEX_FRESH_MS`; typing
 *   filters it here without touching the network, as the dashboard's palette
 *   does with the same route (`/api/search`).
 *
 * What a row does is decided here and only here: the page sends the id of the
 * row chosen, never an address or a path.
 */

import { z } from "zod";
import { join } from "node:path";
import { renameSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { CLIPBOARD_KEEP, ClipboardStore } from "@/shared/clipboard-store";
import * as settings from "./settings";
import { openExternal, outsideAddress } from "./open-external";
import { launchDetached } from "./default-browser";
import { browserLaunch } from "./quicklink-browser";
import { holdGlobalKey } from "./call-hotkeys";
import { listedGame, runningPrograms, storeGameFolders, type StoreGame } from "./game-detect";
import { answerWithRates } from "./currency-rates";
import { unformattedAnswer, type QuickAnswer } from "@/shared/quick-answer";
import type { LauncherStatus } from "@/shared/bridge";
import { takeFocus } from "./window-front";
import { perfEvent } from "./perf-watch";
import { LAUNCHER_PANEL_CSS, launcherBounds, PANEL_WINDOW_HEIGHT, PANEL_WINDOW_WIDTH, samePlace, viewportOff, type PlacementDisplay, type Rect } from "./launcher-placement";
import { installedApps, installedAppsRead, installedGames, listedApps, openListedApp, type InstalledApp } from "./launcher-apps";
import { gameExe, iconCandidates, PICTURE_FILE } from "./launcher-icons";
import { readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { CLIPBOARD_LIMIT, isConcealed, withClip, type ClipEntry } from "@/shared/clipboard-history";
import { DEFAULT_LAUNCHER_BINDING, displayAccelerator, launcherAccelerator } from "@/shared/launcher-hotkey";
import { conflictSentence, findLaunchers, likelyHolders, type FoundLauncher } from "@/shared/launcher-conflicts";
import { execFile } from "node:child_process";
import { showNotice } from "./notices";
import { FOCUS_BACK_MS, PASTE_MAX, pressPaste } from "./launcher-paste";
import { recordLauncherUse, usageScores } from "./launcher-usage";
import { gameKinds, setGameKind } from "./game-kinds";
import { ACTION_KIND, kindAction, LAUNCHER_ROW_ACTIONS, treatedAsGame } from "@/shared/game-kinds";
import { searchableCommand, systemCommands, type SystemCommand } from "@/shared/system-commands";
import { settingsPages } from "@/shared/system-settings";
import { byFrecency } from "../../../../dashboard/packages/core/src/frecency";
import { typedUrl } from "../../../../dashboard/packages/core/src/typed-url";
import { isGameLauncher, isGamesQuery, LAUNCHER_CHANNELS, LAUNCHER_COMMAND_KEYS_MAX, rankAcross, scoredMatches, webSearchUrl, type LauncherAnswer, type LauncherCommandKey, type LauncherRow } from "@/shared/launcher";
import { app, BrowserWindow, clipboard, dialog, ipcMain, nativeImage, net, powerMonitor, safeStorage, screen, session, shell, type IpcMainInvokeEvent } from "electron";

/** How long after start the hidden window is made, so it does not compete with the main window's first load. */
export const WARM_DELAY_MS = 4_000;
/** How long after the window is put away the index and the program list are
 *  refreshed for the next open, so that work never runs on a press. */
export const REFRESH_AFTER_HIDE_MS = 2_000;
/** How long Polaris's index is used before an open asks for it again. */
const INDEX_FRESH_MS = 60_000;
/** How long an answer waits for a program's picture before going without it: under one frame. */
const ICON_WAIT_MS = 12;
/** The most programs whose picture is read ahead of the first search, most used first. */
const ICONS_AHEAD = 400;
/** The most rows of each kind, so the list stays one screen. */
const PER_KIND = 6;
/** The most games the games command lists. */
const MAX_GAMES = 60;

export interface LauncherHost {
    /** The Polaris in use, or null before one is set. */
    readonly server: () => string | null;
    /** Show the Polaris window at a path of the Polaris in use. */
    readonly showPolaris: (path?: string) => void;
    /** The device plugins installed here, each with its page in Settings, for "Configure <name>". */
    readonly plugins?: () => readonly {
        readonly id: string;
        readonly name: string;
        readonly path: string;
        /** Its groups of settings and settings, each leading to that place on its page. */
        readonly places?: readonly { readonly label: string; readonly path: string; readonly words: readonly string[]; }[];
    }[];
    /** The plugin bridge's snapshot, so the instance's palette lists them with their settings in the reader's language. */
    readonly pluginsSnapshot?: () => Promise<unknown>;
}

let host: LauncherHost | null = null;
let window: BrowserWindow | null = null;
let warmTimer: NodeJS.Timeout | null = null;
let refreshTimer: NodeJS.Timeout | null = null;
/** Whether the window's page has drawn, so a press can show it straight away. */
let ready = false;
let release: (() => void) | null = null;
/** The accelerator held now, or null. */
let heldAccelerator: string | null = null;
let launchersFound: FoundLauncher[] = [];
/** What each row listed last does, by its id. */
let actions = new Map<string, () => void>();
/** The usage key of each row listed last that is ranked by use (see `launcher-usage`), by its id. */
let useKeys = new Map<string, string>();
/** The program behind each app row listed last, for its icon. */
let appPaths = new Map<string, InstalledApp>();
/** Each answer's number, so an action names the list its row was drawn from. */
let answerVersion = 0;
/** The program behind each app row of the last few answers, by answer number then row id: an action on a row the
 *  page drew acts on that row's program, even when a newer answer has numbered its rows differently. */
const answeredApps = new Map<number, ReadonlyMap<string, InstalledApp>>();
/** How many answers an action may still name: a few keystrokes' worth. */
const ANSWERS_KEPT = 8;
/** Program icons already worked out, by the program's `path`. Bounded by the list of installed programs. */
const appIcons = new Map<string, string | null>();
/** Pictures being read now, so one program is read once. */
const iconReads = new Map<string, Promise<string | null>>();
/** The instance whose `/launcher` page the window shows, or null for the window's own panel. */
let remote: string | null = null;
/** Changes with every show, hide and display change, so a check begun for an earlier one stops. */
let placeGeneration = 0;
/** When, after a show, the window is checked: Windows settles a window's scale a moment after it is moved. */
const VERIFY_MS = [150, 600] as const;
/** What the page is asked about itself for that check. */
const PAGE_METRICS = z.object({ width: z.number().finite().positive(), height: z.number().finite().positive(), dpr: z.number().finite().positive() });

/** The dashboard's own sections, listed even before its index answers. */
const PAGES: readonly { label: string; path: string; }[] = [
    { label: "Home", path: "/home" },
    { label: "Chat", path: "/chat" },
    { label: "Mail", path: "/mail" },
    { label: "Drive", path: "/drive" },
    { label: "Tasks", path: "/tasks" },
    { label: "Notes", path: "/notes" },
    { label: "Calendar", path: "/calendar" },
    { label: "Vault", path: "/vault" },
    { label: "Polar", path: "/polar" },
    { label: "Deploy", path: "/apps/deploy" },
    { label: "Account settings", path: "/account" }
];

const indexSchema = z.object({
    resources: z
        .array(
            z.object({
                id: z.string().max(200),
                kind: z.string().max(40),
                label: z.string().max(300),
                context: z.string().max(500),
                href: z.string().max(2048).regex(/^\/(?!\/)/)
            })
        )
        .max(5000)
});

type IndexEntry = z.infer<typeof indexSchema>["resources"][number];

let index: { readonly server: string; readonly at: number; readonly entries: readonly IndexEntry[]; } | null = null;
let indexNotice: string | null = null;
let indexing: Promise<void> | null = null;

/** Ask the Polaris in use for its index, with the window's own sign-in. */
function refreshIndex(): Promise<void> {
    const origin = host?.server() ?? null;
    if (!origin) {
        indexNotice = "Connect to a Polaris to search it.";
        return Promise.resolve();
    }
    if (index?.server === origin && Date.now() - index.at < INDEX_FRESH_MS) return Promise.resolve();
    indexing ??= (async () => {
        try {
            const response = await net.fetch(`${origin}/api/search`, {
                credentials: "include",
                cache: "no-store",
                signal: AbortSignal.timeout(8000)
            });
            if (response.status === 401 || response.status === 403) {
                index = null;
                indexNotice = "Sign in to Polaris to search it from here.";
                return;
            }
            const parsed = indexSchema.safeParse(response.ok ? await response.json() : null);
            if (!parsed.success) {
                indexNotice = "Polaris did not answer the search. Its pages are still listed.";
                return;
            }
            index = { server: origin, at: Date.now(), entries: parsed.data.resources };
            indexNotice = null;
        } catch {
            indexNotice = index ? null : "Polaris could not be reached. Its pages are still listed.";
        } finally {
            indexing = null;
        }
    })();
    return indexing;
}

let clips: readonly ClipEntry[] = [];

/** The history between runs: encrypted by the system, or memory only (see `clipboard-store`). */
let store: ClipboardStore | null = null;

/**
 * The history file is written off the main process's turn: up to a thousand
 * clips of 20,000 characters each, written synchronously after every copy, held
 * the window while someone copied and pasted. A write in flight never lands
 * after the file was removed (`generation`); at quit it is written at once.
 */
let clipWrites: Promise<void> = Promise.resolve();
let clipGeneration = 0;
let clipWritesSync = false;

function clipboardStore(): ClipboardStore {
    const path = join(app.getPath("userData"), "clipboard-history.bin");
    const writeNow = (data: Uint8Array) => {
        const temp = `${path}.${process.pid}.${Date.now()}.tmp`;
        writeFileSync(temp, data, { mode: 0o600 });
        try {
            renameSync(temp, path);
        } catch (caught) {
            rmSync(temp, { force: true });
            throw caught;
        }
    };
    const writeLater = async (data: Uint8Array, generation: number) => {
        if (generation !== clipGeneration) return;
        const temp = `${path}.${process.pid}.${Date.now()}.tmp`;
        await writeFile(temp, data, { mode: 0o600 });
        if (generation !== clipGeneration) {
            await rm(temp, { force: true });
            return;
        }
        await rename(temp, path).catch(async (caught: unknown) => {
            await rm(temp, { force: true });
            throw caught;
        });
    };
    store ??= new ClipboardStore(
        {
            available: () => safeStorage.isEncryptionAvailable(),
            encrypt: (text) => safeStorage.encryptString(text),
            decrypt: (data) => safeStorage.decryptString(Buffer.from(data))
        },
        {
            read: () => {
                try {
                    return readFileSync(path);
                } catch (caught) {
                    if ((caught as NodeJS.ErrnoException).code === "ENOENT") return null;
                    throw caught;
                }
            },
            write: (data) => {
                if (clipWritesSync) return writeNow(data);
                const generation = clipGeneration;
                clipWrites = clipWrites.then(() => writeLater(data, generation)).catch(() => undefined);
            },
            remove: () => {
                clipGeneration += 1;
                rmSync(path, { force: true });
            }
        }
    );
    return store;
}

/** How long after a copy the history is written: a burst of copies is one write. */
const CLIP_SAVE_MS = 2_000;
let clipSave: NodeJS.Timeout | null = null;

function saveClipsSoon(): void {
    if (clipSave) return;
    clipSave = setTimeout(saveClipsNow, CLIP_SAVE_MS);
    clipSave.unref?.();
}

function saveClipsNow(): void {
    if (clipSave) clearTimeout(clipSave);
    clipSave = null;
    if (!settings.toggle("launcherClipboard")) return;
    clips = clipboardStore().save(clips, Date.now(), keepMs());
}

function keepMs(): number {
    return CLIPBOARD_KEEP[settings.launcherClipboardKeep()];
}

/** Whether the history outlives a restart on this computer. */
export function clipboardPersists(): boolean {
    return clipboardStore().persists();
}

/** The retention changed: prune now, so a shorter time takes effect at once. */
export function followClipboardKeep(): void {
    clips = clipboardStore().save(clips, Date.now(), keepMs());
}

/**
 * The rows for `text`. `hostOnly` is the dashboard's palette asking: it has
 * Polaris's own rows already, so only what it cannot find is listed.
 */
function rowsFor(text: string, answer: QuickAnswer | null, hostOnly = false): LauncherAnswer {
    const query = text.trim();
    const next = new Map<string, () => void>();
    const paths = new Map<string, InstalledApp>();
    const keys = new Map<string, string>();
    const rows: LauncherRow[] = [];
    const add = (row: Omit<LauncherRow, "id">, action: () => void, useKey?: string) => {
        const id = String(rows.length);
        rows.push({ id, ...row });
        next.set(id, action);
        if (useKey) keys.set(id, useKey);
    };
    const origin = host?.server() ?? null;
    const uses = usageScores();
    const pageKey = (page: { path: string; }) => `page:${page.path}`;
    const appKey = (app: { path: string; }) => `app:${app.path}`;
    const kinds = gameKinds();
    // What somebody said a program is wins over what it is found to be (Raycast's Treat as Game / Treat as Application).
    const folders = gameFolderList();
    // Found by the store that lists it, or by living in an installed game's folder whichever shortcut or entry listed it.
    const isGame = (app: InstalledApp) => treatedAsGame(gameStore(app) !== null || listedGame(app, folders) !== null, kinds.get(app.path));
    const addApp = (app: InstalledApp) => {
        const game = isGame(app);
        const store = game ? gameStore(app) : null;
        add(
            { kind: "app", title: app.label, subtitle: appSubtitle(app), ...(game ? { game: true } : {}), ...(store ? { store } : {}), actions: [kindAction(game)] },
            () => void openListedApp(app.path, (reason) => sayNotStarted(app.label, reason)),
            appKey(app)
        );
        paths.set(String(rows.length - 1), app);
    };
    const addPage = (page: { label: string; path: string; }) => add({ kind: "page", title: page.label, subtitle: "Open in Polaris" }, () => host?.showPolaris(page.path), pageKey(page));

    // Answered even for the dashboard's palette: it drops this row whenever it
    // works the sum out itself (the same `@polaris/core` calculator), so a sum is
    // never listed twice, and a palette from an older Polaris that cannot work
    // out "539€ + 21%" or a conversion still shows the answer from here.
    // An answer waiting on a rate says so, and has nothing to copy.
    // The card is the launcher's own panel's (Raycast's calculator card); a palette ignores it.
    const card = answer?.card ? { card: answer.card } : {};
    if (answer?.unavailable) add({ kind: "answer", title: answer.value, subtitle: answer.label, ...card }, () => undefined);
    else if (answer) add({ kind: "answer", title: answer.value, subtitle: `${answer.label} - Enter copies it`, ...card, use: answer.copy ?? answer.value, plain: unformattedAnswer(answer.value, answer.copy, "en-US") }, () => void clipboard.writeText(answer.copy ?? answer.value));

    if (/^clip(\s|$)/i.test(query) && settings.toggle("launcherClipboard")) {
        const rest = query.slice(4).trim();
        const found = rest ? clips.filter((clip) => clip.text.toLowerCase().includes(rest.toLowerCase())) : clips;
        for (const clip of found.slice(0, 20)) {
            add({ kind: "clip", title: clip.text.replace(/\s+/g, " ").slice(0, 200), subtitle: "Clipboard - Enter copies it" }, () => void clipboard.writeText(clip.text));
        }
    } else if (query) {
        // An address typed whole leads: it is what Enter should do. Only http,
        // https and mailto qualify (`@polaris/core` `typedUrl`), and
        // `openExternal` checks the scheme again before anything opens.
        const link = typedUrl(query);
        if (link) add({ kind: "url", title: `Open ${link.host}`, subtitle: link.url }, () => openExternal(link.url));
        // Every list is searched on its own and then ranked as one, so a program
        // named what was typed is not listed under a Polaris page that only
        // mentions it (BUG-0288).
        const found: { item: () => void; score: number; }[] = [];
        const take = <T>(matches: readonly { item: T; score: number; }[], addOne: (item: T) => void) => {
            for (const { item, score } of matches) found.push({ item: () => addOne(item), score });
        };
        if (origin && !hostOnly) {
            const entryKey = (entry: IndexEntry) => `polaris:${entry.href}`;
            take(scoredMatches(query, index?.server === origin ? index.entries : [], PER_KIND, entryKey, uses), (entry) =>
                add({ kind: "polaris", title: entry.label, subtitle: entry.context }, () => host?.showPolaris(entry.href), entryKey(entry))
            );
            take(scoredMatches(query, PAGES.map((page) => ({ ...page, context: "Polaris" })), 3, pageKey, uses), addPage);
            const pluginPages = (host?.plugins?.() ?? []).flatMap((plugin) => [
                { label: `Configure ${plugin.name}`, path: plugin.path, context: plugin.name, subtitle: "Device plugin - opens its settings" },
                ...(plugin.places ?? []).map((place) => ({ label: `${plugin.name} - ${place.label}`, path: place.path, context: place.words.join(" "), subtitle: `Setting of ${plugin.name}` }))
            ]);
            take(scoredMatches(query, pluginPages, PER_KIND, pageKey, uses), (page) =>
                add({ kind: "page", title: page.label, subtitle: page.subtitle }, () => host?.showPolaris(page.path), pageKey(page))
            );
        }
        const commandKey = (command: SystemCommand) => `system:${command.id}`;
        const commands = systemCommands(process.platform, process.env).map((command) => ({ ...command, ...searchableCommand(command) }));
        take(scoredMatches(query, commands, 3, commandKey, uses), (command) =>
            add(
                { kind: "system", title: command.label, subtitle: command.confirm ? "System - asks before it runs" : "System", command: command.id },
                () => void runSystemCommand(command),
                commandKey(command)
            )
        );
        // The system's own settings pages, by name or another word for them.
        const settingsKey = (page: { id: string; }) => `settings:${page.id}`;
        take(scoredMatches(query, settingsPages(process.platform).map((page) => ({ ...page, context: "System settings" })), 3, settingsKey, uses), (page) =>
            add(
                { kind: "system", title: page.label, subtitle: "System settings" },
                () => void shell.openExternal(page.uri).catch(() => showNotice({ title: `${page.label} did not open`, body: "This computer refused it. Open it from the system's own menu.", tag: "launcher-system" })),
                settingsKey(page)
            )
        );
        // "games": every game and game launcher, most used first (Raycast's Game Launcher), above the rest: they are what the command asked for.
        const games = isGamesQuery(query) ? byFrecency(listedApps().filter((app) => isGame(app) || isGameLauncher(app.label)), appKey, uses).slice(0, MAX_GAMES) : [];
        take(games.map((app) => ({ item: app, score: Number.MAX_SAFE_INTEGER })), addApp);
        const listedGames = new Set(games.map((app) => app.path));
        take(
            scoredMatches(query, listedApps().map((app) => ({ ...app, context: "" })), PER_KIND, appKey, uses).filter((entry) => !listedGames.has(entry.item.path)),
            addApp
        );
        for (const addOne of rankAcross(found)) addOne();
        if (origin) {
            add({ kind: "polar", title: `Ask Polar "${query.slice(0, 120)}"`, subtitle: "Opens Polar with the question ready to send" }, () =>
                host?.showPolaris(`/polar?new=1&prompt=${encodeURIComponent(query.slice(0, 4000))}`)
            );
        }
        const engine = settings.launcherEngine();
        add({ kind: "web", title: `Search the web for "${query.slice(0, 120)}"`, subtitle: "Opens in your browser" }, () => openExternal(webSearchUrl(engine, query)));
        if (settings.toggle("launcherClipboard") && clips.some((clip) => clip.text.toLowerCase().includes(query.toLowerCase()))) {
            add({ kind: "clip", title: "Search clipboard history", subtitle: `Type "clip ${query.slice(0, 40)}"` }, () => undefined);
        }
    } else if (!hostOnly) {
        // Nothing typed: what is used most and lately, as Raycast's root opens.
        if (origin) for (const page of byFrecency(PAGES, pageKey, uses).slice(0, 6)) addPage(page);
        for (const app of byFrecency(listedApps(), appKey, uses).filter((app) => uses.has(appKey(app))).slice(0, 4)) addApp(app);
    }
    actions = next;
    appPaths = paths;
    answerVersion += 1;
    answeredApps.set(answerVersion, paths);
    for (const old of answeredApps.keys()) if (answeredApps.size > ANSWERS_KEPT) answeredApps.delete(old);
    useKeys = keys;
    return { rows, notice: origin ? indexNotice : "Connect to a Polaris to search it.", version: answerVersion };
}

/**
 * Run a system command, asking first when it ends the session or cannot be
 * undone. The question is the system's own message box: the launcher has just
 * been put away, and Restart must not hang on a page that may not draw.
 */
async function runSystemCommand(command: SystemCommand): Promise<void> {
    if (command.confirm) {
        const { response } = await dialog.showMessageBox({
            type: "warning",
            title: command.label,
            message: `${command.label} now?`,
            detail: command.id === "empty-trash" ? "What is in it is deleted for good." : "Unsaved work in open programs may be lost.",
            buttons: [command.label, "Cancel"],
            defaultId: 1,
            cancelId: 1,
            noLink: true
        });
        if (response !== 0) return;
    }
    execFile(command.file, [...command.args], { windowsHide: true, timeout: 60_000 }, (failed) => {
        if (!failed) return;
        console.warn(`launcher: ${command.id} failed`, failed.message);
        showNotice({ title: `${command.label} did not work`, body: "This computer refused it. Try it from the system's own menu.", tag: "launcher-system" });
    });
}

/**
 * The launcher entries a device button or a custom action can run, by a
 * stable id (`system:<command>`, `page:<path>`): the system commands and the
 * Polaris pages the launcher lists. Rows found by a search (apps, answers)
 * are not here: their ids live only as long as that search.
 */
export function launcherEntries(): { entry: string; label: string; }[] {
    const commands = systemCommands(process.platform, process.env).map((command) => ({ entry: `system:${command.id}`, label: command.label }));
    const pages = PAGES.filter((page) => /^\/[A-Za-z0-9/_-]{0,48}$/.test(page.path)).map((page) => ({ entry: `page:${page.path}`, label: page.label }));
    return [...commands, ...pages];
}

/** Run one of `launcherEntries` the way the launcher does (a command that ends the session still asks). False when it is not one. */
export function runLauncherEntry(entry: string): boolean {
    if (entry.startsWith("system:")) {
        const command = systemCommands(process.platform, process.env).find((item) => `system:${item.id}` === entry);
        if (!command) return false;
        void runSystemCommand(command);
        return true;
    }
    const page = PAGES.find((item) => `page:${item.path}` === entry);
    if (!page || !host) return false;
    host.showPolaris(page.path);
    return true;
}

function hide(): void {
    if (!window || window.isDestroyed() || !window.isVisible()) return;
    window.hide();
    placeGeneration++;
    // Put away by a lost focus the page did not see: it closes its panel, so
    // the next open is a fresh one with the field focused.
    window.webContents.send(LAUNCHER_CHANNELS.hidden);
    refreshSoon();
    void upgradeOwnPanel(window);
}

/**
 * Refresh what the next open searches - the index and, once stale, the
 * program list - shortly after the window is put away, while nobody is looking
 * at it, so a press only shows the window.
 */
function refreshSoon(): void {
    if (refreshTimer) clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => {
        refreshTimer = null;
        if (window && !window.isDestroyed() && window.isVisible()) return;
        void refreshIndex();
        installedApps();
        void readIconsAhead();
    }, REFRESH_AFTER_HIDE_MS);
    refreshTimer.unref?.();
}

/**
 * The kept window shows its own panel because the instance did not serve its
 * search page when it was made - not signed in yet, offline, an older host.
 * Ask again as it is put away, and make it again for that page once it does, so
 * keeping the window never keeps the fallback.
 */
async function upgradeOwnPanel(kept: BrowserWindow): Promise<void> {
    const origin = host?.server() ?? null;
    if (remote || !origin || !(await servesLauncher(origin))) return;
    if (window !== kept || kept.isDestroyed() || kept.isVisible() || remote) return;
    kept.destroy();
    make();
}

/** A program the launcher could not start: said by the system, since the launcher is already put away. */
function sayNotStarted(label: string, reason: string): void {
    showNotice({ title: `${label} didn't open`, body: reason, tag: "launcher-start" });
}

/** What a store's row says under its name, from the `store:id` it is listed by. */
/** Where a listed app comes from, and that its store is updating it. */
function appSubtitle(app: { path: string; launch?: { kind: string; }; updating?: boolean; }): string {
    const source = app.launch && app.launch.kind !== "open" ? appSource(app.path) : "Application";
    return app.updating ? `${source} - updating` : source;
}

let folderMemo: { games: readonly StoreGame[]; folders: StoreGame[]; } | null = null;
/** The installed games' folders, made ready to compare once per listing. */
function gameFolderList(): StoreGame[] {
    const games = installedGames();
    if (!folderMemo || folderMemo.games !== games) folderMemo = { games, folders: storeGameFolders(games) };
    return folderMemo.folders;
}

/** The store a listed program is a game of, or null for an application (a shortcut, a packaged app, a store's own client). */
function gameStore(app: { path: string; launch?: { kind: string; }; }): string | null {
    if (!app.launch || app.launch.kind === "open" || app.launch.kind === "packaged") return null;
    const source = appSource(app.path);
    return source === "Application" ? null : source;
}

function appSource(path: string): string {
    const store = path.slice(0, path.indexOf(":"));
    return { packaged: "Application", epic: "Epic Games", steam: "Steam", gog: "GOG", ubisoft: "Ubisoft Connect" }[store] ?? "Application";
}

/** One file's picture as a PNG data URL: an image read as it is, a program's icon asked of the system. Null when it gives none. */
async function pictureOf(path: string): Promise<string | null> {
    const found = await stat(path).then((info) => info.isFile() || path.endsWith(".app"), () => false);
    if (!found) return null;
    const image = PICTURE_FILE.test(path)
        ? (() => {
              const read = nativeImage.createFromPath(path);
              return read.isEmpty() ? null : read.resize({ width: 32, height: 32, quality: "good" });
          })()
        : await app.getFileIcon(path, { size: "normal" }).catch(() => null);
    const url = image && !image.isEmpty() ? image.toDataURL() : null;
    return url && url.startsWith("data:image/png;base64,") && url.length < 200_000 ? url : null;
}

/**
 * A listed program's picture, worked out once per program: the first of its
 * own pictures that exists (`iconCandidates`), else, for a store game, its
 * executable's icon. Null leaves the row its kind's generic glyph.
 */
async function iconOf(listed: InstalledApp): Promise<string | null> {
    if (appIcons.has(listed.path)) return appIcons.get(listed.path) ?? null;
    let url: string | null = null;
    for (const file of iconCandidates(listed, process.platform)) {
        url = await pictureOf(file);
        if (url) break;
    }
    const folder = listed.folder;
    if (!url && folder) {
        const entries = await readdir(folder, { withFileTypes: true }).catch(() => []);
        const exes = entries.filter((entry) => entry.isFile() && /\.exe$/i.test(entry.name)).slice(0, 200).map((entry) => join(folder, entry.name));
        const exe = gameExe(listed.label, exes);
        if (exe) url = await pictureOf(exe);
    }
    appIcons.set(listed.path, url);
    return url;
}

function readIcon(listed: InstalledApp): Promise<string | null> {
    let read = iconReads.get(listed.path);
    if (!read) {
        read = iconOf(listed)
            .catch(() => null)
            .finally(() => iconReads.delete(listed.path));
        iconReads.set(listed.path, read);
    }
    return read;
}

/** The pictures of the programs a search is likeliest to list, one at a time while the launcher is away. */
async function readIconsAhead(): Promise<void> {
    const likely = byFrecency(listedApps(), (app) => `app:${app.path}`, usageScores()).slice(0, ICONS_AHEAD);
    for (const listed of likely) {
        if (window && !window.isDestroyed() && window.isVisible()) return;
        if (!appIcons.has(listed.path)) await readIcon(listed);
    }
}

/** Ask the launcher's own panel to ask again, for what arrived after its answer. */
function sayRefreshed(): void {
    if (window && !window.isDestroyed() && window.isVisible()) window.webContents.send(LAUNCHER_CHANNELS.refreshed);
}

/**
 * The rows with each program's icon added. An answer never waits on the disk:
 * a picture not read within `ICON_WAIT_MS` is left out and the panel asks
 * again once it is there.
 */
async function withIcons(answer: LauncherAnswer): Promise<LauncherAnswer> {
    // Taken now: a newer keystroke numbers its rows while this one is read.
    const listed = answer.rows.map((row) => (row.kind === "app" ? appPaths.get(row.id) : undefined));
    const reads = listed.flatMap((app) => (app && !appIcons.has(app.path) ? [readIcon(app)] : []));
    if (reads.length) {
        const all = Promise.all(reads);
        const late = await Promise.race([
            all.then(() => false),
            new Promise<boolean>((done) => setTimeout(done, ICON_WAIT_MS, true))
        ]);
        if (late) void all.then(sayRefreshed);
    }
    const rows = answer.rows.map((row, at) => {
        const app = listed[at];
        const icon = app ? appIcons.get(app.path) : undefined;
        return icon ? { ...row, icon } : row;
    });
    return { ...answer, rows };
}

/**
 * Whether the instance serves the dashboard's own search page to this
 * session: a 200 from `/launcher`. A host from before it, or no session, is a
 * 404 - and anything that is not a quick 200 means the window's own panel.
 */
async function servesLauncher(origin: string): Promise<boolean> {
    try {
        const response = await session.defaultSession.fetch(`${origin}/launcher`, {
            redirect: "manual",
            cache: "no-store",
            signal: AbortSignal.timeout(4000)
        });
        void response.body?.cancel().catch(() => undefined);
        return response.status === 200;
    } catch {
        return false;
    }
}

/** The window's own panel, drawn from the rows here. */
function loadOwnPanel(target: BrowserWindow): void {
    remote = null;
    void target.loadFile(join(__dirname, "..", "renderer", "launcher.html"));
}

function create(): BrowserWindow {
    const made = new BrowserWindow({
        show: false,
        frame: false,
        // The size of the panel and its results (see `launcherBounds`); what the
        // panel does not fill is clear, so only the panel shows.
        width: PANEL_WINDOW_WIDTH,
        height: PANEL_WINDOW_HEIGHT,
        transparent: true,
        hasShadow: false,
        thickFrame: false,
        roundedCorners: false,
        resizable: false,
        minimizable: false,
        maximizable: false,
        fullscreenable: false,
        skipTaskbar: true,
        alwaysOnTop: true,
        title: "Polaris search",
        // A panel on macOS comes up over the app in front without bringing
        // Polaris's other windows along.
        ...(process.platform === "darwin" ? { type: "panel" } : {}),
        backgroundColor: "#00000000",
        webPreferences: {
            preload: join(__dirname, "..", "preload", "launcher.js"),
            contextIsolation: true,
            sandbox: true,
            nodeIntegration: false,
            webviewTag: false,
            navigateOnDragDrop: false,
            spellcheck: false,
            // Kept hidden for hours between presses: a throttled page would
            // draw its first frames late and jerky on the next show, and run
            // the panel's own close and open work only once shown.
            backgroundThrottling: false
        }
    });
    made.setAlwaysOnTop(true, "pop-up-menu");
    made.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    // Every Polaris result is opened in the main window; this one never leaves its page.
    made.webContents.on("will-navigate", (event) => event.preventDefault());
    made.webContents.on("did-fail-load", (_event, code, _description, url, isMainFrame) => {
        // The instance's page did not load (offline, a certificate): the own panel instead.
        if (isMainFrame && remote && code !== -3 && url.startsWith(remote) && !made.isDestroyed()) loadOwnPanel(made);
    });
    made.webContents.on("did-finish-load", () => void made.webContents.insertCSS(LAUNCHER_PANEL_CSS).catch(() => undefined));
    made.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    // Windows hands every window the app menu: here it would only take the Alt key.
    made.removeMenu();
    // Activated later than it was shown (the foreground lock let go): the page takes the keys then too.
    made.on("focus", () => made.webContents.focus());
    made.on("blur", hide);
    made.once("ready-to-show", () => {
        if (window === made) ready = true;
    });
    made.once("closed", () => {
        if (window === made) {
            window = null;
            ready = false;
        }
    });
    const origin = host?.server() ?? null;
    void (origin ? servesLauncher(origin) : Promise.resolve(false)).then((served) => {
        if (made.isDestroyed()) return;
        if (served && origin) {
            remote = origin;
            void made.loadURL(`${origin}/launcher`).catch(() => {
                if (!made.isDestroyed() && remote === origin) loadOwnPanel(made);
            });
        } else loadOwnPanel(made);
    });
    return made;
}

type ShownDisplay = PlacementDisplay & { id: number; scaleFactor: number; };

/** The display under the pointer now, and where the window goes on it; see `launcherBounds`. */
function wantedPlace(target: BrowserWindow): { display: ShownDisplay; bounds: Rect; } {
    const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    return { display, bounds: launcherBounds(display, target.webContents.getZoomFactor()) };
}

/**
 * Set the bounds, and set them again when the window did not take them.
 * Windows sizes a window moved onto a display with another scale factor by
 * the scale of the display it is leaving, so one call can leave it the wrong
 * size (electron/electron#10862); the second call is made from the right
 * display. The minimize-and-restore `takeFocus` may fall back to can also put
 * back an older placement, so this runs after it too.
 */
function applyBounds(target: BrowserWindow, bounds: Rect): void {
    for (let attempt = 0; attempt < 2 && !samePlace(target.getBounds(), bounds); attempt++) target.setBounds(bounds);
}

/**
 * Bring the window up on the screen the pointer is on, centered across it at a
 * fixed height, the panel growing downward as results arrive. The place is
 * worked out again on every show, never kept from the last one.
 */
function place(target: BrowserWindow, query = ""): void {
    const { display, bounds } = wantedPlace(target);
    applyBounds(target, bounds);
    takeFocus(target, process.platform, "pop-up-menu");
    applyBounds(target, bounds);
    const shown = target.getBounds();
    target.webContents.send(LAUNCHER_CHANNELS.opened, query);
    verify(target, display, bounds, shown);
}

/** A display plugged in, unplugged, rescaled or rearranged while the launcher is up: it moves to where it belongs now. */
function displaysChanged(): void {
    if (!window || window.isDestroyed() || !window.isVisible()) return;
    const { display, bounds } = wantedPlace(window);
    applyBounds(window, bounds);
    verify(window, display, bounds, window.getBounds());
}

/**
 * Once the window has settled, compare what it and its page got with what was
 * asked, set the bounds again if they differ, and leave one `perf.log` line for
 * the show: numbers only, so a window that still opens wrong can be read after
 * the fact. A one-pixel step first, or the same bounds again could be ignored.
 */
function verify(target: BrowserWindow, display: ShownDisplay, bounds: Rect, shown: Rect): void {
    const generation = ++placeGeneration;
    const zoom = target.webContents.getZoomFactor();
    const rect = (value: Rect) => `${value.x}:${value.y}:${value.width}:${value.height}`;
    const stale = () => generation !== placeGeneration || target.isDestroyed() || !target.isVisible();
    let corrections = 0;
    VERIFY_MS.forEach((delay, step) => setTimeout(() => {
        if (stale()) return;
        void target.webContents
            .executeJavaScript("({ width: window.innerWidth, height: window.innerHeight, dpr: window.devicePixelRatio })")
            .catch(() => null)
            .then((raw: unknown) => {
                if (stale()) return;
                const page = PAGE_METRICS.safeParse(raw).data;
                const settled = target.getBounds();
                if (!samePlace(settled, bounds) || (page !== undefined && viewportOff(page, bounds, zoom))) {
                    corrections++;
                    target.setBounds({ ...bounds, height: bounds.height - 1 });
                    target.setBounds(bounds);
                }
                if (step < VERIFY_MS.length - 1) return;
                perfEvent("launcher-show", {
                    display: String(display.id),
                    screen: rect(display.bounds),
                    work: rect(display.workArea),
                    scale: String(display.scaleFactor),
                    asked: rect(bounds),
                    shown: rect(shown),
                    settled: rect(settled),
                    inner: page ? `${page.width}:${page.height}` : "-",
                    dpr: page ? String(page.dpr) : "-",
                    zoom: String(zoom),
                    corrections
                });
            });
    }, delay).unref?.());
}

/** The per-row keys held now, each with the way to let it go. */
let commandKeys: (() => void)[] = [];

/**
 * Hold the account's per-row keys system-wide, replacing the ones held before.
 * A key that is not one the system can hold, or that another program (or the
 * launcher's own key) already holds, is skipped. Answers how many were taken.
 */
export function holdCommandKeys(keys: readonly LauncherCommandKey[], open: (href: string) => void): number {
    for (const release of commandKeys) release();
    commandKeys = [];
    for (const key of keys) {
        const accelerator = launcherAccelerator(key.binding);
        if (!accelerator) continue;
        const release = holdGlobalKey(accelerator, () => open(key.href));
        if (release) commandKeys.push(release);
    }
    return commandKeys.length;
}

/** The key's press: open the launcher, or put it away when it is in front. */
export function toggleLauncher(): void {
    if (window && !window.isDestroyed() && window.isVisible() && window.isFocused()) {
        hide();
        return;
    }
    // The index is a quick request answered later; the program list is only
    // read here when it never was (see `listedApps`), never refreshed on a press.
    void refreshIndex();
    listedApps();
    // Pointed at another Polaris since the window was made: make it again for that one.
    const origin = host?.server() ?? null;
    if (window && !window.isDestroyed() && remote && remote !== origin) window.destroy();
    if (window && !window.isDestroyed() && ready) {
        place(window);
        return;
    }
    // Still loading (pressed during the warm-up), or not made yet: show it once it has drawn.
    const made = window && !window.isDestroyed() ? window : make();
    made.once("ready-to-show", () => {
        if (window === made) place(made);
    });
}

/**
 * Bring the launcher up from the main window - its header search, its search
 * key, its "More apps" row - with what was already typed there. Never puts it
 * away, unlike the key. False when the launcher is switched off, so the page
 * opens its own search instead.
 */
export function showLauncher(query: string): boolean {
    if (!settings.toggle("launcher")) return false;
    void refreshIndex();
    listedApps();
    const origin = host?.server() ?? null;
    if (window && !window.isDestroyed() && remote && remote !== origin) window.destroy();
    if (window && !window.isDestroyed() && ready) {
        place(window, query);
        return true;
    }
    const made = window && !window.isDestroyed() ? window : make();
    made.once("ready-to-show", () => {
        if (window === made) place(made, query);
    });
    return true;
}

function make(): BrowserWindow {
    ready = false;
    window = create();
    return window;
}

/**
 * Make the window ahead of the first press, hidden, for the Polaris in use, and
 * fill the index and the program list it will search - so a press only shows it.
 */
function warm(): void {
    if (warmTimer) clearTimeout(warmTimer);
    warmTimer = null;
    if (!settings.toggle("launcher")) return;
    const origin = host?.server() ?? null;
    if (window && !window.isDestroyed() && remote && remote !== origin) window.destroy();
    if (!window || window.isDestroyed()) make();
    void refreshIndex();
    installedApps();
    void installedAppsRead().then(readIconsAhead, () => undefined);
}

function warmSoon(): void {
    if (warmTimer) clearTimeout(warmTimer);
    warmTimer = setTimeout(warm, WARM_DELAY_MS);
}

/** Whether a game, or a full-screen window, was in front at the game watcher's last look. */
let gameInFront = false;

/** Game mode: the key is let go while a game is in front, so it reaches the game. */
function pausedForGame(): boolean {
    return gameInFront && settings.toggle("launcherGameMode");
}

/**
 * The game watcher saw a game or a full-screen window come to the front, or
 * leave it: the key is let go or taken back. Only the launcher's key - the
 * call keys (push to talk, mute) are meant for while somebody plays and stay held.
 */
export function followGameForeground(busy: boolean): void {
    if (busy === gameInFront) return;
    gameInFront = busy;
    if (recordingTimer) return;
    holdKey();
}

function holdKey(): void {
    release?.();
    release = null;
    heldAccelerator = null;
    if (!settings.toggle("launcher") || pausedForGame()) return;
    const accelerator = launcherAccelerator(settings.launcherBinding()) ?? launcherAccelerator(DEFAULT_LAUNCHER_BINDING);
    if (!accelerator) return;
    release = holdGlobalKey(accelerator, toggleLauncher);
    if (release) heldAccelerator = accelerator;
}

/** Look once at the launchers installed and running: never on a timer. */
async function lookForLaunchers(): Promise<void> {
    const [apps, running] = await Promise.all([
        installedAppsRead().catch(() => []),
        runningPrograms().catch(() => [] as string[])
    ]);
    launchersFound = findLaunchers(process.platform, apps.map((app) => app.label), running);
}

/** The look under way, so several reads at once share one. */
let looking: Promise<void> | null = null;

function lookOnce(): Promise<void> {
    looking ??= lookForLaunchers().finally(() => {
        looking = null;
    });
    return looking;
}

/**
 * The key as the settings show it, from what is known now. Never waits on a
 * look at other launchers: that lists every running program (`tasklist` on
 * Windows) and every installed one, and the settings page reads this on every
 * open, change and focus. When the key is not held, a look runs in the
 * background and `onLooked` hears it when the look changed what the settings say.
 */
export async function launcherStatus(onLooked?: () => void): Promise<LauncherStatus> {
    const now = status();
    if (now.enabled && !now.held && !pausedForGame()) {
        void lookOnce().then(() => {
            if (status().problem !== now.problem) onLooked?.();
        });
    }
    return now;
}

function status(): LauncherStatus {
    const enabled = settings.toggle("launcher");
    const accelerator = launcherAccelerator(settings.launcherBinding()) ?? launcherAccelerator(DEFAULT_LAUNCHER_BINDING) ?? "Alt+Space";
    const key = displayAccelerator(accelerator, process.platform);
    const held = heldAccelerator === accelerator;
    const problem = enabled && !held && !pausedForGame() ? conflictSentence(key, likelyHolders(accelerator, launchersFound)) : null;
    return { enabled, key, held, problem, others: launchersFound.map((found) => found.name) };
}

/** Hold a newly recorded key. A key the system refuses is not kept, and the
 *  one before it is held again. */
export async function setLauncherBinding(binding: string): Promise<LauncherStatus> {
    if (recordingTimer) clearTimeout(recordingTimer);
    recordingTimer = null;
    const accelerator = launcherAccelerator(binding);
    if (!accelerator) return { ...status(), problem: "That shortcut cannot be used. Include Ctrl, Alt or Cmd, or use a function key." };
    const before = settings.launcherBinding();
    settings.rememberLauncherBinding(binding);
    holdKey();
    if (settings.toggle("launcher") && !heldAccelerator && !pausedForGame()) {
        await lookForLaunchers();
        const refused = status();
        settings.rememberLauncherBinding(before);
        holdKey();
        return { ...status(), problem: refused.problem };
    }
    return status();
}

/** The longest a recording keeps the key let go. */
const RECORDING_MS = 30_000;
let recordingTimer: NodeJS.Timeout | null = null;

/** Let the key go while a new one is recorded, and take it back after. */
export function recordLauncherKey(recording: boolean): void {
    if (recordingTimer) clearTimeout(recordingTimer);
    recordingTimer = null;
    if (recording) {
        release?.();
        release = null;
        heldAccelerator = null;
        // Settings closed mid-recording never say they stopped: take it back anyway.
        recordingTimer = setTimeout(() => {
            recordingTimer = null;
            if (!heldAccelerator) holdKey();
        }, RECORDING_MS);
    } else holdKey();
}

/** The switch in the settings changed: take or let go of the key. */
export function followLauncherSettings(): void {
    holdKey();
    if (!settings.toggle("launcher") && window && !window.isDestroyed()) window.destroy();
    else warmSoon();
    watchClipboard();
}

let clipTimer: NodeJS.Timeout | null = null;
let lastClip = "";

/**
 * Keep what is copied while the history is on. Electron has no event for a
 * clipboard change, and the operating systems' own (Windows'
 * `AddClipboardFormatListener`, macOS's change count) need a native module this
 * app does not ship, so the history looks once a second: one read of the text,
 * compared with the last, skipped while nobody has touched the computer for a
 * minute. Off - the default - nothing runs at all.
 */
function watchClipboard(): void {
    const wanted = settings.toggle("launcherClipboard");
    if (!wanted) {
        if (clipTimer) clearInterval(clipTimer);
        clipTimer = null;
        if (clipSave) clearTimeout(clipSave);
        clipSave = null;
        clips = [];
        lastClip = "";
        // Off means kept nowhere: the file goes too.
        clipboardStore().clear();
        return;
    }
    if (clipTimer) return;
    clips = clipboardStore().load(Date.now(), keepMs());
    let looking = false;
    void clipboard.readText().then((text) => (lastClip = text), () => undefined);
    clipTimer = setInterval(() => {
        if (looking || powerMonitor.getSystemIdleTime() > 60) return;
        looking = true;
        void lookAtClipboard().finally(() => {
            looking = false;
        });
    }, 1000);
    clipTimer.unref();
}

/** A raw platform format, as Electron's clipboard names one. */
function osFormat(format: string): string {
    return `electron application/osclipboard;format="${format}"`;
}

async function lookAtClipboard(): Promise<void> {
    const text = await clipboard.readText();
    if (text === lastClip) return;
    lastClip = text;
    const concealed = await isConcealed(process.platform, {
        has: (format) => clipboard.has(osFormat(format)).catch(() => false),
        read: async (format) => {
            try {
                const [item] = await clipboard.read();
                const blob = await item?.getType(osFormat(format));
                return blob instanceof Blob ? new Uint8Array(await blob.arrayBuffer()) : null;
            } catch {
                return null;
            }
        }
    }).catch(() => true);
    // Copied again while this looked: the newer copy is the next look's.
    if (!concealed && lastClip === text && settings.toggle("launcherClipboard")) {
        const now = Date.now();
        clips = withClip(clips, text, now, CLIPBOARD_LIMIT);
        saveClipsSoon();
    }
}

export function clearClipboardHistory(): void {
    clips = [];
    clipboardStore().clear();
}

/**
 * Whether a call came from the launcher's page: its window, and its top frame
 * on the page it was given - the window's own file, or the instance's
 * `/launcher` - never a frame inside it or a page it was moved to.
 */
function fromLauncher(event: IpcMainInvokeEvent): boolean {
    if (!window || window.isDestroyed() || event.sender !== window.webContents) return false;
    const frame = event.senderFrame;
    if (!frame || frame.parent) return false;
    try {
        const url = new URL(frame.url);
        return remote ? url.origin === new URL(remote).origin && url.pathname === "/launcher" : url.protocol === "file:";
    } catch {
        return false;
    }
}

/** Take the key and answer the launcher page. Called once, when the app is ready. */
export function startLauncher(given: LauncherHost): void {
    host = given;
    screen.on("display-added", displaysChanged);
    screen.on("display-removed", displaysChanged);
    screen.on("display-metrics-changed", displaysChanged);
    ipcMain.handle(LAUNCHER_CHANNELS.query, async (event, raw: unknown, rawMode: unknown) => {
        const text = z.string().max(500).safeParse(raw);
        if (!fromLauncher(event) || !text.success) return { rows: [], notice: null };
        const answer = answerWithRates(text.data, sayRefreshed);
        if (rawMode === "host-only") return withIcons(rowsFor(text.data, answer, true));
        // Never waited on: a keystroke answers from what is held (the last index,
        // stale or not), and the panel asks again when a first one lands.
        if (indexing && !index) void indexing.then(sayRefreshed);
        return withIcons(rowsFor(text.data, answer));
    });
    ipcMain.handle(LAUNCHER_CHANNELS.open, (event, raw: unknown) => {
        // A path of the instance, from its own palette; never another address.
        const path = z.string().max(2048).regex(/^\/(?!\/)[^\\]*$/).safeParse(raw);
        if (!fromLauncher(event) || !remote || !path.success) return;
        hide();
        host?.showPolaris(path.data);
    });
    ipcMain.handle(LAUNCHER_CHANNELS.hotkeys, (event, raw: unknown) => {
        // The account's per-row keys, sent by the instance's palette each time
        // it loads them: the list replaces the one held before.
        const keys = z
            .array(z.object({ binding: z.string().max(60), href: z.string().max(2048).regex(/^\/(?!\/)[^\\]*$/) }))
            .max(LAUNCHER_COMMAND_KEYS_MAX)
            .safeParse(raw);
        if (!fromLauncher(event) || !remote || !keys.success) return 0;
        return holdCommandKeys(keys.data, (href) => host?.showPolaris(href));
    });
    ipcMain.handle(LAUNCHER_CHANNELS.run, (event, raw: unknown) => {
        const id = z.string().max(10).safeParse(raw);
        const action = fromLauncher(event) && id.success ? actions.get(id.data) : undefined;
        if (!action) return false;
        hide();
        const useKey = id.success ? useKeys.get(id.data) : undefined;
        if (useKey) recordLauncherUse(useKey);
        action();
        return true;
    });
    ipcMain.handle(LAUNCHER_CHANNELS.act, (event, rawId: unknown, rawAction: unknown, rawVersion: unknown) => {
        const id = z.string().max(10).safeParse(rawId);
        const action = z.enum(LAUNCHER_ROW_ACTIONS).safeParse(rawAction);
        const version = z.number().int().positive().safeParse(rawVersion);
        // The row the page drew, from the answer it drew it from: never whatever row has that id now.
        const listed = fromLauncher(event) && id.success && action.success && version.success ? answeredApps.get(version.data)?.get(id.data) : undefined;
        if (!listed || !action.success) return false;
        setGameKind(listed.path, ACTION_KIND[action.data], gameStore(listed) !== null ? "game" : "app");
        return true;
    });
    // Also under its name from before the rename. Removable once no supported desktop app or host predates the rename (desktop 0.1.124).
    for (const channel of [LAUNCHER_CHANNELS.plugins, "launcher:addons"]) ipcMain.handle(channel, async (event) => {
        // The instance's own palette only: the window's own panel lists them from `plugins` above.
        if (!fromLauncher(event) || !remote) return null;
        return (await host?.pluginsSnapshot?.().catch(() => null)) ?? null;
    });
    ipcMain.handle(LAUNCHER_CHANNELS.hide, (event) => {
        if (fromLauncher(event)) hide();
    });
    ipcMain.handle(LAUNCHER_CHANNELS.clearClipboard, (event) => {
        if (fromLauncher(event)) clearClipboardHistory();
    });
    // Quick AI's answer, or a calculator answer, into the program in front. The
    // clipboard keeps the text either way.
    ipcMain.handle(LAUNCHER_CHANNELS.paste, async (event, raw: unknown) => {
        const text = z.string().min(1).max(PASTE_MAX).safeParse(raw);
        if (!fromLauncher(event) || !text.success) return false;
        clipboard.writeText(text.data);
        hide();
        await new Promise((done) => setTimeout(done, FOCUS_BACK_MS));
        return pressPaste();
    });
    // A quicklink, from the instance's palette: a web or mail address only, in a
    // browser named from a fixed list (never a program the page names).
    ipcMain.handle(LAUNCHER_CHANNELS.openLink, async (event, rawUrl: unknown, rawBrowser: unknown) => {
        const url = z.string().max(4096).safeParse(rawUrl);
        const browser = z.string().max(20).safeParse(rawBrowser);
        const address = url.success ? outsideAddress(url.data) : null;
        if (!fromLauncher(event) || !remote || !address) return false;
        hide();
        const launch = browser.success ? browserLaunch(browser.data, address) : null;
        if (launch) {
            try {
                await launchDetached(launch.file, launch.args);
                return true;
            } catch (caught) {
                console.warn("[launcher] quicklink browser", caught);
            }
        }
        openExternal(address);
        return true;
    });
    holdKey();
    watchClipboard();
    warmSoon();
    // Refused at start: look once at who has it, so the settings can say.
    if (settings.toggle("launcher") && !heldAccelerator) void lookOnce();
}

/** Let the key go and close the window, as the app quits. */
export function stopLauncher(): void {
    screen.removeListener("display-added", displaysChanged);
    screen.removeListener("display-removed", displaysChanged);
    screen.removeListener("display-metrics-changed", displaysChanged);
    release?.();
    release = null;
    if (clipTimer) clearInterval(clipTimer);
    clipTimer = null;
    // Quitting: the last copies are written now, not after the process is gone.
    if (clipSave) {
        // A write still queued holds older clips than this one: it must not land after it.
        clipGeneration += 1;
        clipWritesSync = true;
        saveClipsNow();
    }
    if (warmTimer) clearTimeout(warmTimer);
    warmTimer = null;
    if (refreshTimer) clearTimeout(refreshTimer);
    refreshTimer = null;
    if (window && !window.isDestroyed()) window.destroy();
}
