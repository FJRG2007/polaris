/**
 * The programs installed on this computer, for the launcher to open. On
 * Windows, in the order Vicinae's `win-app-database.cpp` reads them, each
 * program listed once - as the first source to list it, with the names of
 * every copy: Store and Xbox apps, the Start menu's shortcuts, the Desktop's,
 * the games of Epic, Steam, GOG and Ubisoft (`launcher-stores.ts`), then what
 * only the registry knows (`launcher-programs.ts`: `App Paths`, uninstall
 * entries). On macOS the `.app` bundles in the Applications folders.
 *
 * The listing is kept on disk, so the first open after a restart answers from
 * it instead of waiting on a read; it is read again when the launcher is first
 * warmed, as it is put away once the listing is older than `FRESH_MS`, a short
 * while after a shortcut appears or goes in a folder it watches, and when the
 * game watcher asks after `MAX_AGE_MS` - never on a timer of its own and never
 * on a press, which only shows what was listed. Each is opened the way it
 * was listed - a shortcut through the shell as a double-click would, a game
 * through its store's own link or launcher - never with arguments the launcher
 * made up from typed text. A shortcut is read for its target without
 * resolving it, which can wait on the network.
 *
 * Linux is not indexed: a `.desktop` entry handed to the shell opens in a text
 * editor on most desktops, and running its `Exec` line safely means a parser
 * for the Desktop Entry spec's field codes, which this does not carry yet.
 */

import { z } from "zod";
import { join } from "node:path";
import { homedir } from "node:os";
import { app, shell } from "electron";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { shellStart, ShellUnavailable } from "./default-browser";
import type { StoreGame } from "./game-detect";
import { exeDescription } from "./launcher-exe-info";
import { nextTurn } from "./next-turn";
import { shortcutIcon, urlShortcutIcon } from "./launcher-icons";
import { mkdirSync, readFileSync, watch, type FSWatcher } from "node:fs";
import { readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { gameFolders, isPackagedAppId, isVettedLaunchUri, regQuery, storeAppsReport, type AppLaunch, type StoreReport } from "./launcher-stores";
import * as programs from "./launcher-programs";

export interface InstalledApp {
    readonly label: string;
    /** Unique per program: the shortcut's path, or a store's `store:id`. */
    readonly path: string;
    /** How it starts; a shortcut or bundle without one is opened by `path`. */
    readonly launch?: AppLaunch;
    /** A file to take its picture from, when that is not `path` itself. */
    readonly icon?: string;
    /** A store game's install folder. */
    readonly folder?: string;
    /** Other names it is found by: its executable's, its folder's, another source's. */
    readonly aliases?: readonly string[];
    /** What a shortcut or entry starts, when known. */
    readonly target?: string;
    /** Its store is updating it (`StoreApp.updating`). */
    readonly updating?: boolean;
}

/** How long a listing is trusted before the next open reads it again. */
const FRESH_MS = 10 * 60_000;
/** The oldest a listing may get while the launcher is not opened: the game watcher reads it again past this (Flow Launcher's 30 h). */
export const MAX_AGE_MS = 30 * 60 * 60_000;
/** A watched folder settles this long after its last change before it is read again, and waits at most `WATCH_MAX_MS`. */
export const WATCH_SETTLE_MS = 3_000;
export const WATCH_MAX_MS = 20_000;
/** The most apps kept, so an odd machine cannot fill memory with shortcuts. */
const MAX_APPS = 4000;
const MAX_DEPTH = 3;
/** Bumped whenever what a listing holds changes, so an older one on disk is read again rather than trusted. */
export const INDEX_VERSION = 5;
const MAX_INDEX_BYTES = 8 * 1024 * 1024;

interface Listing {
    readonly apps: readonly InstalledApp[];
    /** Every store game with its folder, kept even when the launcher lists it by a Start menu shortcut. */
    readonly games: readonly StoreGame[];
    /** What each game store's reader saw, for the launcher's settings (`storeReports`). */
    readonly stores?: readonly StoreReport[];
}

let cached: (Listing & { readonly at: number; }) | null = null;
let reading: Promise<Listing> | null = null;
/** Whether a listing was ever started, so the game watcher starts at most one itself. */
let started = false;
let diskLoaded = false;

const text = (max: number) => z.string().min(1).max(max);
const launchSchema = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("open"), path: text(2000) }),
    z.object({ kind: z.literal("uri"), uri: text(2000) }),
    z.object({ kind: z.literal("packaged"), id: text(500) }),
    z.object({ kind: z.literal("exe"), path: text(2000), cwd: text(2000), args: z.array(text(2000)).max(4).optional() })
]);
const SKIP_REASONS = ["unreadable", "badId", "notInstalled", "uninstalling", "missingFolder", "tool", "soundtrack", "addon", "notGame", "noLaunch", "limit"] as const;
const storeReportSchema = z.object({
    store: z.enum(["steam", "epic", "gog", "ubisoft"]),
    places: z.array(z.object({ path: text(2000), found: z.boolean() })).max(40),
    found: z.number().int().nonnegative(),
    skipped: z.array(z.object({ reason: z.enum(SKIP_REASONS), count: z.number().int().positive() })).max(SKIP_REASONS.length)
});
const indexSchema = z.object({
    version: z.literal(INDEX_VERSION),
    at: z.number().int().nonnegative(),
    apps: z.array(z.object({
        label: text(300),
        path: text(2000),
        launch: launchSchema.optional(),
        icon: text(2000).optional(),
        folder: text(2000).optional(),
        aliases: z.array(text(300)).max(12).optional(),
        target: text(2000).optional(),
        updating: z.boolean().optional()
    })).max(MAX_APPS),
    games: z.array(z.object({ name: text(300), folder: text(2000), store: text(300).optional() })).max(MAX_APPS),
    stores: z.array(storeReportSchema).max(8).optional()
});

/**
 * A listing kept on disk, or null when it is missing, from another version,
 * or not what one looks like. What it says is checked again before anything
 * in it is opened, as a fresh listing's would be.
 */
export function parseIndex(json: unknown): (Listing & { readonly at: number; }) | null {
    const parsed = indexSchema.safeParse(json);
    return parsed.success ? parsed.data : null;
}

/** Where the listing is kept, or null when there is no profile folder to keep it in. */
function indexFile(): string | null {
    try {
        const folder = app.getPath("userData");
        return folder ? join(folder, "launcher-index.json") : null;
    } catch {
        return null;
    }
}

/** The listing kept on disk, read once, so the first open after a restart has something to show. */
function loadIndex(): void {
    if (diskLoaded) return;
    diskLoaded = true;
    const path = indexFile();
    if (!path) return;
    try {
        const raw = readFileSync(path, "utf8");
        if (raw.length <= MAX_INDEX_BYTES) cached ??= parseIndex(JSON.parse(raw));
    } catch {
        // None yet, or unreadable: the first listing writes one.
    }
}

/** Keep a listing on disk, replacing the last one whole: a failed write leaves the old one. */
async function saveIndex(listing: Listing & { readonly at: number; }): Promise<void> {
    const path = indexFile();
    if (!path) return;
    const temp = `${path}.${process.pid}.${listing.at}.tmp`;
    try {
        await writeFile(temp, JSON.stringify({ version: INDEX_VERSION, ...listing }), { mode: 0o600 });
        await rename(temp, path);
    } catch {
        await rm(temp, { force: true }).catch(() => undefined);
    }
}

function roots(platform: NodeJS.Platform): string[] {
    if (platform === "win32") {
        const programs = join("Microsoft", "Windows", "Start Menu", "Programs");
        return [process.env.ProgramData, process.env.APPDATA].filter((dir): dir is string => Boolean(dir)).map((dir) => join(dir, programs));
    }
    if (platform === "darwin") return ["/Applications", "/Applications/Utilities", "/System/Applications", join(homedir(), "Applications")];
    return [];
}

function userDesktop(): string | undefined {
    try {
        return app.getPath("desktop");
    } catch {
        return undefined;
    }
}

/**
 * What an installer drops beside its program that is not a program: its
 * uninstaller, and links to its documents and web pages ("Git Release Notes",
 * "Node.js website", "Inno Setup FAQ", "User manual (PDF, English)").
 * Raycast lists only what opens as an app, and so does this.
 */
const NOT_A_PROGRAM = /\b(uninstall\w*|read ?me|faqs?|release notes|revision history|change ?log|documentation|manuals?|user guide|licen[cs]e|website|web site|support cent(?:er|re)|live support|example scripts)\b/i;

/** Whether a Start menu shortcut's name is a program somebody would open, not its uninstaller or documents. */
export function isProgramShortcut(label: string): boolean {
    return !/^uninstall/i.test(label) && !NOT_A_PROGRAM.test(label);
}

/**
 * What a Windows shortcut starts, or null when it cannot be read. Electron's
 * own reader, which reads what the shortcut stores and does not resolve it
 * (resolving can wait on a network share); only real on Windows.
 */
function readShortcut(path: string): { target: string | null; icon: string | null; } {
    try {
        const link = shell.readShortcutLink(path);
        return { target: link.target && /\.exe$/i.test(link.target) ? link.target : null, icon: shortcutIcon(link, process.env) };
    } catch {
        return { target: null, icon: null };
    }
}

/**
 * What an Internet shortcut opens (`steam://rungameid/570`), so the store's own
 * row and it are one program, and the `IconFile` it is drawn with.
 */
async function readInternetShortcut(path: string): Promise<{ target: string | null; icon: string | null; }> {
    const info = await stat(path).catch(() => null);
    const text = info && info.size <= 64 * 1024 ? await readFile(path, "utf8").catch(() => null) : null;
    return text === null ? { target: null, icon: null } : { target: programs.urlShortcutTarget(text), icon: urlShortcutIcon(text, process.env) };
}

async function walk(platform: NodeJS.Platform, dir: string, depth: number, out: InstalledApp[], maxDepth = MAX_DEPTH): Promise<void> {
    if (out.length >= MAX_APPS) return;
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
        const path = join(dir, entry.name);
        if (platform === "darwin") {
            if (entry.isDirectory() && entry.name.endsWith(".app")) out.push({ label: entry.name.slice(0, -4), path });
            continue;
        }
        if (entry.isDirectory()) {
            if (depth < maxDepth) await walk(platform, path, depth + 1, out, maxDepth);
            continue;
        }
        if (!/\.(lnk|url|appref-ms)$/i.test(entry.name)) continue;
        const label = entry.name.replace(/\.(lnk|url|appref-ms)$/i, "");
        if (!isProgramShortcut(label)) continue;
        if (/\.lnk$/i.test(entry.name)) {
            // A synchronous shell call each: one per turn, so a folder of hundreds does not hold the window.
            await nextTurn();
            const { target, icon } = readShortcut(path);
            out.push({ label, path, ...(target ? { target, aliases: programs.exeAliases(target) } : {}), ...(icon ? { icon } : {}) });
        } else if (/\.url$/i.test(entry.name)) {
            const { target, icon } = await readInternetShortcut(path);
            out.push({ label, path, ...(target ? { target } : {}), ...(icon ? { icon } : {}) });
        } else {
            out.push({ label, path });
        }
    }
}

const files: programs.ProgramFiles = {
    exists: (path) => stat(path).then((info) => info.isFile(), () => false),
    exes: async (folder) => {
        const entries = await readdir(folder, { withFileTypes: true }).catch(() => []);
        return entries.filter((entry) => entry.isFile() && /\.exe$/i.test(entry.name)).slice(0, 200).map((entry) => join(folder, entry.name));
    },
    describe: exeDescription
};

/** What only the registry knows on Windows: `App Paths`, then uninstall entries. */
async function registryPrograms(): Promise<[programs.FoundProgram[], programs.FoundProgram[]]> {
    const [appPaths, uninstall] = await Promise.all([programs.readHives(programs.APP_PATHS_HIVES, regQuery), programs.readHives(programs.UNINSTALL_HIVES, regQuery)]);
    return Promise.all([programs.appPathPrograms(appPaths, files, process.env).catch(() => []), programs.uninstallPrograms(uninstall, files, process.env).catch(() => [])]);
}

async function read(platform: NodeJS.Platform): Promise<Listing> {
    const menu: InstalledApp[] = [];
    for (const root of roots(platform)) await walk(platform, root, 0, menu);
    const desktop: InstalledApp[] = [];
    if (platform === "win32") for (const root of programs.desktopFolders(userDesktop(), process.env)) await walk(platform, root, 0, desktop, 0);
    const [{ apps: stores, reports }, [appPaths, uninstall], detected] = platform === "win32"
        ? await Promise.all([storeAppsReport().catch(() => ({ apps: [], reports: [] })), registryPrograms().catch((): [programs.FoundProgram[], programs.FoundProgram[]] => [[], []]), gameFolders().catch(() => [])])
        : [{ apps: [], reports: [] }, [[], []] as [programs.FoundProgram[], programs.FoundProgram[]], []];
    const packaged = stores.filter((store) => store.launch.kind === "packaged");
    const games = stores.filter((store) => store.launch.kind !== "packaged");
    const apps = programs.mergePrograms<InstalledApp>([packaged, menu, desktop, games, appPaths, uninstall], MAX_APPS);
    const storeGames = stores.flatMap((store) => (store.folder ? [{ name: store.label, folder: store.folder, ...(store.store ? { store: store.store } : {}) }] : []));
    return {
        apps,
        games: [...storeGames, ...detected.map((game) => ({ name: game.name, folder: game.folder, store: game.store }))].slice(0, MAX_APPS),
        ...(platform === "win32" ? { stores: reports } : {})
    };
}

function refresh(platform: NodeJS.Platform): void {
    if (reading) return;
    started = true;
    watchFolders(platform);
    reading = read(platform)
        .then((listing) => {
            cached = { at: Date.now(), ...listing };
            void saveIndex(cached);
            return listing;
        })
        .finally(() => {
            reading = null;
        });
}

let watchers: FSWatcher[] | null = null;
let settle: NodeJS.Timeout | null = null;
let firstChange = 0;

/**
 * When to read a watched folder again after a change: `settle` after the last
 * change, but no later than `max` after the first one, so an installer that
 * writes for a minute is read once it is done and a stream of changes cannot
 * put the read off forever. Pure, for the tests.
 */
export function settleDelay(now: number, first: number, settleMs = WATCH_SETTLE_MS, maxMs = WATCH_MAX_MS): number {
    return Math.max(0, Math.min(settleMs, first + maxMs - now));
}

/** Watch where shortcuts appear - the Start menu, both Desktops, per-user installs - and read again once a change settles. */
function watchFolders(platform: NodeJS.Platform): void {
    if (watchers || (platform !== "win32" && platform !== "darwin")) return;
    watchers = [];
    const folders = platform === "win32"
        ? [...roots(platform), ...programs.desktopFolders(userDesktop(), process.env), ...(process.env.LOCALAPPDATA ? [join(process.env.LOCALAPPDATA, "Programs")] : [])]
        : roots(platform);
    for (const folder of folders) {
        try {
            const watcher = watch(folder, { recursive: true, persistent: false }, (_event, name) => {
                if (name && !/\.(lnk|url|appref-ms|exe|app)$/i.test(String(name))) return;
                const now = Date.now();
                if (!settle) firstChange = now;
                else clearTimeout(settle);
                settle = setTimeout(() => {
                    settle = null;
                    refresh(platform);
                }, settleDelay(now, firstChange));
                settle.unref?.();
            });
            watcher.on("error", () => watcher.close());
            watchers.push(watcher);
        } catch {
            // Missing or not watchable: the next open reads it anyway.
        }
    }
}

/** The installed apps: the last listing straight away (from disk after a restart), read again behind it when stale. */
export function installedApps(platform: NodeJS.Platform = process.platform): readonly InstalledApp[] {
    loadIndex();
    if (!cached || Date.now() - cached.at > FRESH_MS) refresh(platform);
    return cached?.apps ?? [];
}

/**
 * The installed apps as last listed, for a press and the rows it draws: never
 * read again here, since reading spawns the system's slow listing
 * (`Get-StartApps`) and on a press it competes with the window coming up.
 * `installedApps` refreshes it as the launcher is put away. Only a launcher
 * that has never listed anything starts the first listing.
 */
export function listedApps(platform: NodeJS.Platform = process.platform): readonly InstalledApp[] {
    if (!started) return installedApps(platform);
    return cached?.apps ?? [];
}

/** The installed apps once a listing has been read, for the conflict check. */
export async function installedAppsRead(platform: NodeJS.Platform = process.platform): Promise<readonly InstalledApp[]> {
    installedApps(platform);
    return (await reading)?.apps ?? cached?.apps ?? [];
}

/**
 * The installed store games and their folders from the last listing, for the
 * game watcher, which asks on every look: answered from memory. It starts a
 * listing only when none was ever started (the launcher switched off, say) or
 * the last one is older than `MAX_AGE_MS`.
 */
export function installedGames(platform: NodeJS.Platform = process.platform): readonly StoreGame[] {
    if (platform === "win32") {
        loadIndex();
        if (!started || !cached || Date.now() - cached.at > MAX_AGE_MS) refresh(platform);
    }
    return cached?.games ?? [];
}

/**
 * What each game store's reader saw in the last listing, and when, for the
 * launcher's settings: null before any listing on Windows. Asking starts a
 * listing when the last one is stale, as opening the launcher does, and
 * `onRead` hears when the one under way is done.
 */
export function storeReports(onRead?: () => void, platform: NodeJS.Platform = process.platform): { at: number; stores: readonly StoreReport[]; } | null {
    if (platform !== "win32") return null;
    installedApps(platform);
    if (reading && onRead) void reading.then(onRead, () => undefined);
    return cached?.stores ? { at: cached.at, stores: cached.stores } : null;
}

/** The apps as last listed, from memory or disk, never starting a listing: for the game watcher's look. */
export function lastListedApps(): readonly InstalledApp[] {
    loadIndex();
    return cached?.apps ?? [];
}

/** Whether `path` is one of the apps listed, so only those can be opened. */
export function isListedApp(path: string): boolean {
    return cached?.apps.some((app) => app.path === path) ?? false;
}

/**
 * Start a program the person is meant to see, detached from Polaris so closing
 * one never closes the other. The file and each argument go as they are: no
 * shell reads them. Settles true once it started, false if it could not.
 */
export function startProgram(file: string, args: readonly string[], cwd?: string): Promise<boolean> {
    return new Promise((resolve) => {
        try {
            const child = spawn(file, [...args], { cwd, detached: true, stdio: "ignore", windowsHide: false, shell: false });
            child.once("error", () => resolve(false));
            child.once("spawn", () => resolve(true));
            child.unref();
        } catch {
            // Gone since it was listed, or not a program at all: nothing to start.
            resolve(false);
        }
    });
}

/** What starting a listed app goes through: swapped for recorders in the tests, so nothing starts. */
export interface StartSystem {
    /** Hand a target to the desktop's Explorer (`shellStart`); rejects with `ShellUnavailable` when it cannot take it. */
    readonly shellStart: (target: string) => Promise<void>;
    /** Electron's `shell.openExternal`, inside Polaris's own process. */
    readonly openExternal: (uri: string) => Promise<void>;
    /** Electron's `shell.openPath`: an empty string, or why it failed. */
    readonly openPath: (path: string) => Promise<string>;
    /** A shortcut that starts `file` with `args` in `cwd`, written where Polaris keeps its own; its path, or null. */
    readonly shortcut: (file: string, args: readonly string[], cwd: string | undefined) => string | null;
    /** Whether a link scheme has a program registered to open it. */
    readonly schemeRegistered: (scheme: string) => Promise<boolean>;
    /** Run a program directly, as Polaris's own child: only when Explorer cannot. */
    readonly run: (file: string, args: readonly string[], cwd: string | undefined) => Promise<boolean>;
    readonly exists: (path: string) => Promise<boolean>;
}

/** The store each launch link belongs to, named the way the person knows it. */
const SCHEME_STORES: Readonly<Record<string, string>> = { steam: "Steam", "com.epicgames.launcher": "the Epic Games Launcher", uplay: "Ubisoft Connect" };

/** An argument as Windows reads it back out of a command line: quoted when it holds a space. */
export function commandArg(arg: string): string {
    return /\s/.test(arg) ? `"${arg}"` : arg;
}

/**
 * Hand `target` to Explorer, so it starts outside Polaris's process tree; else,
 * for a target Explorer cannot take (a comma in it, no Explorer), `fallback`.
 *
 * Why Explorer: every Polaris process runs inside a job, and so does whatever
 * Polaris starts itself. A store's launcher started that way - Steam's
 * `steam.exe`, the Epic Games Launcher, a browser - is only a messenger that
 * hands the request to the copy already running, and it exits without doing so
 * (BUG-0167, BUG-0020): nothing opens and nothing says why. Explorer starts it
 * the way a double-click on the desktop would. Packaged apps were already
 * started this way, which is why they opened and store games did not.
 */
async function throughShell(target: string, system: StartSystem, fallback: () => Promise<void>): Promise<void> {
    try {
        await system.shellStart(target);
    } catch (error) {
        if (!(error instanceof ShellUnavailable)) throw error;
        await fallback();
    }
}

/**
 * Start a listed app the way it was listed, outside Polaris's process tree.
 * Answers null once it was handed on, or the sentence that says why it could
 * not be started - never nothing, so a press on Enter is always answered.
 * What the started program then does is its own: Explorer cannot tell.
 */
export async function startListedApp(listed: InstalledApp, system: StartSystem): Promise<string | null> {
    const launch = listed.launch ?? { kind: "open" as const, path: listed.path };
    const failed = `Polaris couldn't start ${listed.label}.`;
    const gone = `${listed.label} isn't there anymore. It may have been uninstalled.`;
    try {
        switch (launch.kind) {
            case "open": {
                if (!(await system.exists(launch.path))) return gone;
                let reason = "";
                await throughShell(launch.path, system, async () => {
                    reason = await system.openPath(launch.path);
                });
                return reason ? failed : null;
            }
            case "uri": {
                if (!isVettedLaunchUri(launch.uri)) return failed;
                const scheme = launch.uri.slice(0, launch.uri.indexOf(":"));
                if (!(await system.schemeRegistered(scheme))) {
                    const store = SCHEME_STORES[scheme] ?? "its store";
                    return `${store.charAt(0).toUpperCase()}${store.slice(1)} isn't installed, so ${listed.label} can't be started from here.`;
                }
                await throughShell(launch.uri, system, () => system.openExternal(launch.uri));
                return null;
            }
            case "packaged": {
                if (!isPackagedAppId(launch.id)) return failed;
                await throughShell(`shell:AppsFolder\\${launch.id}`, system, () => Promise.reject(new Error("Explorer is not available")));
                return null;
            }
            case "exe": {
                if (!/\.exe$/i.test(launch.path)) return failed;
                if (!(await system.exists(launch.path))) return gone;
                const args = launch.args ?? [];
                if (args.some((arg) => arg.includes("\""))) return failed;
                const direct = async () => {
                    if (!(await system.run(launch.path, args, launch.cwd))) throw new Error(`${launch.path} did not start`);
                };
                // Explorer passes no arguments, so a program is handed to it as a
                // shortcut that carries them, and its working folder.
                const link = system.shortcut(launch.path, args, launch.cwd);
                await (link ? throughShell(link, system, direct) : direct());
                return null;
            }
        }
    } catch (error) {
        console.warn(`Starting ${listed.path} failed:`, error);
        return failed;
    }
}

/** Where the shortcuts the launcher starts programs through are kept. */
function launchFolder(): string | null {
    try {
        return join(app.getPath("userData"), "launch");
    } catch {
        return null;
    }
}

const startSystem: StartSystem = {
    shellStart: (target) => (process.platform === "win32" ? shellStart(target) : Promise.reject(new ShellUnavailable("Explorer is Windows only"))),
    openExternal: (uri) => shell.openExternal(uri),
    openPath: (path) => shell.openPath(path),
    shortcut: (file, args, cwd) => {
        const folder = launchFolder();
        if (!folder || process.platform !== "win32") return null;
        try {
            mkdirSync(folder, { recursive: true });
            // One file per program, arguments and folder, so two starts never share one.
            const name = `${createHash("sha256").update(JSON.stringify([file, args, cwd ?? ""])).digest("hex").slice(0, 32)}.lnk`;
            const path = join(folder, name);
            return shell.writeShortcutLink(path, "create", { target: file, args: args.map(commandArg).join(" "), ...(cwd ? { cwd } : {}) }) ? path : null;
        } catch {
            return null;
        }
    },
    schemeRegistered: async (scheme) => (await regQuery([`HKCR\\${scheme}\\shell\\open\\command`, "/ve"])) !== null,
    run: (file, args, cwd) => startProgram(file, args, cwd),
    exists: (path) => stat(path).then(() => true, () => false)
};

/**
 * Open the listed app with this `path`, the way it was listed. Anything not
 * listed is ignored (false). The start happens after this returns; when it
 * fails, `onFailed` is told why, in a sentence for the person.
 */
export function openListedApp(path: string, onFailed?: (reason: string) => void): boolean {
    const listed = cached?.apps.find((candidate) => candidate.path === path);
    if (!listed) return false;
    void startListedApp(listed, startSystem).then((reason) => {
        if (reason) onFailed?.(reason);
    });
    return true;
}
