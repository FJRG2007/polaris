/**
 * Which game is running on this computer, the way Discord tells: by looking at
 * the list of running programs and matching it against games it knows.
 *
 * Only the matched game ever leaves this module - its name, its program and when
 * it was first seen. The rest of the process list stays on the computer; the
 * one exception is the settings page asking, on a press, for the names of what
 * is running so somebody can pick one to add as a game, and that list goes to
 * the page on screen and nowhere else.
 *
 * Reading the list is one look every `CHECK_MS`, cheap enough to leave
 * running: a PowerShell kept open and asked again on Windows (`WindowsLister`),
 * which also says where each program lives, so a game an installed store
 * (Epic, Steam, GOG, Ubisoft) put in a folder is known by that store's name
 * for it without being on any list here; `ps` on macOS, and `/proc` on Linux,
 * where a program's name in `ps` is cut to fifteen characters and a game run
 * through a compatibility layer is known by its Windows program name, which is
 * the first word of its command line.
 *
 * Minecraft: Java Edition is the one game that has no program of its own: it
 * is `javaw`/`java`, like any Java program. So for a Java program alone the
 * reader also looks at its command line and window title, and keeps only
 * whether they are Java Edition's client (`isMinecraftCommandLine`,
 * `isMinecraftTitle`); the command line itself never leaves this module.
 *
 * The parsers are pure and tested; the reading is not, because it needs the
 * operating system it is reading.
 */

import { execFile, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import { isAmbientGame } from "@polaris/core/game-identity";
import { KNOWN_GAMES, type KnownGame } from "./known-games";
import { EngineGames, inStoreLibrary, steamLibraryGame } from "./game-engines";
import { childCwd, freshEnvironment, reportDenied, reportWorking, spawnDenied } from "./spawn-guard";
import { pluginProgramKey } from "@polaris/core/device-plugins";
import { canonicalGameName, isGenericGameName, MOJANG_RUNTIME_FOLDERS } from "@polaris/core/generic-game-names";

/** How often the process list is read. */
export const CHECK_MS = 15_000;

/** How often a game that is still running is said again, which is what keeps
 *  the card beside somebody's name alive (the dashboard forgets one after three
 *  minutes without hearing). */
export const REPEAT_MS = 60_000;

/** A program somebody said is a game. */
export interface CustomGame {
    readonly executable: string;
    readonly name: string;
}

/** A running program: its name, and on Windows the file it was started from when that could be read. */
export interface RunningProcess {
    readonly name: string;
    readonly path?: string;
    /** On Windows, set on the program whose window is in front: whether that window covers its whole screen. */
    readonly foreground?: "window" | "fullscreen";
    /**
     * On Windows, whether the program - or one it started - shows a window on
     * the desktop (`READER_SOURCE`). Absent where that could not be read, which
     * is every other system: the program then counts as it always did.
     */
    readonly windowed?: boolean;
    /**
     * Set on a Java runtime (`javaw.exe`, `java`) whose command line or window
     * title is Minecraft: Java Edition's (`isMinecraftCommandLine`,
     * `isMinecraftTitle`). Only this flag leaves the reader - never the command
     * line or the title themselves.
     */
    readonly minecraft?: boolean;
}

/** What a look returns: bare names where the system gives nothing more. */
export type Seen = string | RunningProcess;

/** An installed store game: the folder its store put it in, and the store's name for it. */
export interface StoreGame {
    readonly name: string;
    readonly folder: string;
    /** The store's own id for it (`steam:252950`, `gog:1207658924`), which is
     *  all the dashboard is told so it can fetch the store's own art itself. */
    readonly store?: string;
}

/** The game running now, as it is reported. */
export interface RunningGame {
    readonly key: string;
    readonly name: string;
    /** When this app first saw it, as an ISO moment. */
    readonly startedAt: string;
    /** The store's id for it, when it was started from a store game's folder.
     *  An identity only: no picture ever leaves this computer. */
    readonly store?: string;
    /** The other games running at the same moment, best first, for the dashboard
     *  to choose among: it knows which of them its store calls software. */
    readonly also?: readonly MatchedGame[];
}

/** A program's own name, lowercased, without its folder - the dashboard's key. */
export function programKey(path: string): string {
    return (path.trim().split(/[\\/]/).at(-1) ?? "").trim().toLowerCase();
}

/** Every image name in `tasklist /fo csv /nh` output. */
export function parseTasklist(text: string): string[] {
    const names: string[] = [];
    for (const line of text.split(/\r?\n/)) {
        const match = /^"([^"]+)"/.exec(line.trim());
        if (match?.[1]) names.push(programKey(match[1]));
    }
    return names;
}

/** The most programs one look keeps, and the longest path kept with one. */
const MAX_PROCESSES = 5000;
const MAX_PATH_CHARS = 1024;

/** Every program in the `name<TAB>path<TAB>front<TAB>shown<TAB>mark` lines
 *  `WindowsLister` reads back, `front` being `f` on the program whose window is
 *  in front (`F` when it covers its screen) and `shown` `w` when it shows a
 *  window, `n` when it does not; a line without a path (a process that could
 *  not be opened, or a shell that only gave names) keeps only its name, and one
 *  without `shown` (windows that could not be listed) says nothing either way;
 *  `mark` is `m` on a Java program that is Minecraft: Java Edition. */
export function parseProcessList(text: string): RunningProcess[] {
    const out: RunningProcess[] = [];
    for (const line of text.split(/\r?\n/)) {
        if (out.length >= MAX_PROCESSES) break;
        const [rawName = "", rawPath = "", front = "", shown = "", mark = ""] = line.split("\t");
        const path = rawPath.trim();
        const usable = path.length <= MAX_PATH_CHARS && /^[A-Za-z]:\\/.test(path);
        if (!rawName.trim() && !usable) continue;
        const foreground = front.trim() === "F" ? "fullscreen" : front.trim() === "f" ? "window" : null;
        const windowed = shown.trim() === "w" ? true : shown.trim() === "n" ? false : null;
        out.push({
            name: programKey(usable ? path : `${rawName.trim()}.exe`),
            ...(usable ? { path } : {}),
            ...(foreground ? { foreground } : {}),
            ...(windowed === null ? {} : { windowed }),
            ...(mark.trim() === "m" ? { minecraft: true } : {})
        });
    }
    return out;
}

/**
 * Minecraft: Java Edition runs on a Java runtime, so its program is `javaw.exe`
 * (or `java`), the same as every other Java program - which is why that name
 * alone is never a game. What tells it apart is its command line: the client's
 * main class, the arguments the official launcher and the common third-party
 * ones (Prism, MultiMC, CurseForge, Modrinth, Lunar, Fabric, Quilt, Forge,
 * NeoForge) pass it. Discord matches the same way, an executable plus a piece
 * of its arguments (arRPC `src/process/index.js`). Lowercased, and with no
 * quote or backslash, since they are also compiled into `READER_SOURCE`.
 * A Minecraft server is not playing, so its markers are deliberately absent.
 */
export const MINECRAFT_JAVA_MARKERS: readonly string[] = [
    "net.minecraft.client.main.main",
    "-dminecraft.launcher.brand=",
    "--assetsdir",
    "launch.knot.knotclient",
    "net.minecraft.launchwrapper.launch",
    "org.multimc.entrypoint",
    "org.prismlauncher.entrypoint",
    "--launchtarget forgeclient",
    "--launchtarget neoforgeclient",
    "com.moonsworth.lunar"
];

/**
 * Java Edition's window title: "Minecraft 1.21.4", "Minecraft* 1.20.1 - Multiplayer (3rd-party Server)",
 * or with the mod loader named, "Minecraft NeoForge* 1.21.1 - Singleplayer".
 */
export const MINECRAFT_JAVA_TITLE = /^Minecraft(?: [A-Za-z]+)?[*]? [0-9]|^Minecraft$/;

/** The Java runtimes Java Edition runs on, as `programKey` gives them. */
export const JAVA_PROGRAMS: ReadonlySet<string> = new Set(["java.exe", "javaw.exe", "java", "javaw"]);

/** Whether a Java program's command line is Minecraft: Java Edition's client. */
export function isMinecraftCommandLine(commandLine: string): boolean {
    const text = commandLine.toLowerCase();
    return MINECRAFT_JAVA_MARKERS.some((marker) => text.includes(marker));
}

/** Whether a Java program's window title is Minecraft: Java Edition's. */
export function isMinecraftTitle(title: string): boolean {
    return MINECRAFT_JAVA_TITLE.test(title.trim());
}

/** A `/proc/<pid>/cmdline` or `ps -o args=` line that is Minecraft: Java
 *  Edition: its Java program, flagged; anything else is null. */
export function minecraftFromArgs(args: readonly string[]): RunningProcess | null {
    const name = programKey(args[0] ?? "");
    if (!JAVA_PROGRAMS.has(name) || !isMinecraftCommandLine(args.join(" "))) return null;
    return { name, minecraft: true };
}

/** Every Minecraft: Java Edition client in `ps -A -o args=` output (macOS),
 *  where an argument with a space in it cannot be told apart, so the program
 *  is the first word that names a Java runtime. */
export function parsePsMinecraft(text: string): RunningProcess[] {
    const found: RunningProcess[] = [];
    for (const line of text.split(/\r?\n/)) {
        const words = line.trim().split(/\s+/);
        const at = words.findIndex((word) => JAVA_PROGRAMS.has(programKey(word)));
        const entry = at < 0 ? null : minecraftFromArgs(words.slice(at));
        if (entry) found.push(entry);
    }
    return found;
}

/** Every program in `ps -A -o comm=` output, which on macOS is a full path. */
export function parsePs(text: string): string[] {
    return text
        .split(/\r?\n/)
        .map((line) => programKey(line))
        .filter(Boolean);
}

/** A program's name from a `/proc/<pid>/cmdline`: its first argument, which for a
 *  game under a compatibility layer is the Windows path of the game itself when
 *  the layer is not the first word. */
export function parseCmdline(raw: string): string[] {
    const args = raw.split("\u0000").filter(Boolean);
    const found: string[] = [];
    const first = args[0];
    if (first) found.push(programKey(first));
    // `wine game.exe`, `wine64-preloader Z:\...\game.exe`: the game is whichever
    // argument ends in `.exe`.
    const exe = args.find((arg) => /\.exe$/i.test(arg.trim()));
    if (exe && exe !== first) found.push(programKey(exe));
    return found.filter(Boolean);
}

/** A folder as it is compared: lowercased, backslashes, no trailing separator. */
function folderKey(path: string): string {
    return path.trim().replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase();
}

/** Folders a store record could name that hold far more than one game. */
const SHARED_FOLDERS = new Set([
    "program files", "program files (x86)", "programdata", "windows", "users", "appdata", "games", "common",
    "steamapps", "steamlibrary", "steam", "epic games", "gog games", "gog galaxy", "ubisoft", "ubisoft game launcher",
    "xboxgames", "windowsapps", "rockstar games", "ea games", "ea", "origin games", "battle.net", "blizzard", "blizzard entertainment"
]);

/** Programs that run from a game's folder without being the game: crash
 *  reporters, anti-cheat services, installers and the store's helpers. */
const HELPER = /crash|report|overlay|unins|redist|setup|prereq|easyanticheat|battleye|beservice|webhelper|cefsharp|dotnet/i;

/**
 * Launchers, tray apps and crash handlers that stay running beside a game, or
 * long after it, without being it - by program key. Roblox's from Bloxstrap's
 * own code (it closes `RobloxCrashHandler` together with the player) and the
 * Roblox launcher's own name; the stores' clients from Playnite's library
 * plugins (github.com/JosefNemec/PlayniteExtensions, `source/Libraries`).
 */
export const NOT_PLAYING: ReadonlySet<string> = new Set([
    "robloxplayerlauncher.exe", "robloxcrashhandler.exe", "bloxstrap.exe",
    "steam.exe", "epicgameslauncher.exe", "galaxyclient.exe", "battle.net.exe", "ubisoftconnect.exe"
]);

/** Folders of software that runs beside whatever somebody does (`isAmbientGame`). */
const AMBIENT_FOLDERS = /\\(?:wallpaper_engine|steamvr)\\/i;

/** Whether a running program is ambient software or one of its helpers: a live wallpaper, the VR runtime. */
export function isAmbient(entry: RunningProcess): boolean {
    return isAmbientGame({ key: programKey(entry.name) }) || (entry.path !== undefined && AMBIENT_FOLDERS.test(entry.path));
}

/**
 * The programs that may be a game being played: never a launcher, tray app or
 * crash handler (`NOT_PLAYING`), and on Windows never a program that shows no
 * window, itself or through a program it started. A game left running in the
 * notification area - Roblox closed to the tray, or its player lingering after
 * its window is gone - is running, not being played. Where windows could not be
 * read (`windowed` absent: macOS, Linux, a shell that only gave names) a
 * program counts as it always did, and so does a Store app (under
 * `WindowsApps`): its window sits inside one `ApplicationFrameHost` owns, so
 * the app's own process never shows one of its own.
 */
export function playable(seen: readonly RunningProcess[]): RunningProcess[] {
    return seen.filter((entry) => {
        if (NOT_PLAYING.has(programKey(entry.name))) return false;
        if (isAmbient(entry)) return false;
        return entry.windowed !== false || (entry.path !== undefined && /\\windowsapps\\/i.test(entry.path));
    });
}

/**
 * Store games' folders made ready to compare, leaving out a drive's root and
 * any folder that holds more than one game (`C:\Program Files`, a Steam
 * library's `common`), so a store record pointing at one never makes every
 * program under it a game. The longest folder comes first, so a game installed
 * inside another's folder is called by its own name.
 */
export function storeGameFolders(games: readonly StoreGame[]): StoreGame[] {
    return games
        .map((game) => ({ name: game.name.trim(), folder: folderKey(game.folder), ...(game.store ? { store: game.store } : {}) }))
        // A record named after a folder or a runtime ("bin", "java") - what an
        // older build named a Game Bar match - is never a game's name.
        .filter((game) => !isGenericGameName(game.name) && /^[a-z]:\\./.test(game.folder) && !SHARED_FOLDERS.has(game.folder.split("\\").at(-1) ?? ""))
        .sort((a, b) => b.folder.length - a.folder.length);
}

/** The installed store game `path` was started from, out of `storeGameFolders` output. */
function storeGameOf(path: string, folders: readonly StoreGame[]): StoreGame | null {
    const file = folderKey(path);
    if (HELPER.test(programKey(file))) return null;
    return folders.find((game) => file.startsWith(`${game.folder}\\`)) ?? null;
}

/**
 * Every program running from the installed folder of a game already found
 * (`keys`), shown or not: some games play their sound from a second program
 * that never opens a window, and a mixer has to know that one too.
 */
export function besideGames(seen: readonly RunningProcess[], keys: ReadonlySet<string>, folders: readonly StoreGame[]): string[] {
    const own = seen.flatMap((entry) => {
        const game = entry.path ? storeGameOf(entry.path, folders) : null;
        return game ? [{ key: programKey(entry.name), folder: game.folder }] : [];
    });
    const running = new Set(own.filter((entry) => keys.has(entry.key)).map((entry) => entry.folder));
    return own.filter((entry) => running.has(entry.folder) && !NOT_PLAYING.has(entry.key)).map((entry) => entry.key);
}

/** Whether a program's path runs through one of the Minecraft launcher's Java runtime folders. */
export function inMojangRuntime(path: string | undefined): boolean {
    if (!path) return false;
    const folders = path.toLowerCase().split(/[\\/]/);
    return folders.some((folder) => MOJANG_RUNTIME_FOLDERS.includes(folder));
}

/** One program taken for a game. */
export interface MatchedGame {
    readonly key: string;
    readonly name: string;
    readonly store?: string;
}

/** The most other games one report carries beside the first. */
export const MAX_ALSO = 3;

/**
 * Every game running, out of these programs, best first (empty for none).
 *
 * Somebody's own additions come first, so a program they named themselves is
 * called what they called it, even when it is also on the built-in list. Then
 * the built-in list, then any program started from inside an installed store
 * game's folder, named the way its store names it - the one in front first,
 * since that is the one being played, then in the order the system listed them.
 * `folders` is `storeGameFolders` output.
 */
export function matchGames(
    running: Iterable<Seen>,
    custom: readonly CustomGame[] = [],
    known: readonly KnownGame[] = KNOWN_GAMES,
    folders: readonly StoreGame[] = [],
    /** Filled with every program of those games: one started by another (`PAYDAY3.exe` and
     *  `PAYDAY3-Win64-Shipping.exe`) is one game here, and the second is the one with the sound. */
    programs: Set<string> = new Set()
): MatchedGame[] {
    const seen = [...running].map((entry): RunningProcess => (typeof entry === "string" ? { name: entry } : entry));
    const names = new Set(seen.map((entry) => programKey(entry.name)));
    // A game known by name is still a store's game when it was started from
    // that store's folder, and the store's id is what its art is found by.
    const storeOf = (key: string): { store?: string; } => {
        for (const entry of seen) {
            if (!entry.path || programKey(entry.name) !== key) continue;
            const store = storeGameOf(entry.path, folders)?.store;
            if (store) return { store };
        }
        return {};
    };
    const found: MatchedGame[] = [];
    const add = (game: MatchedGame): void => {
        programs.add(game.key);
        if (!found.some((entry) => entry.key === game.key || entry.name === game.name)) found.push(game);
    };
    for (const game of custom) {
        // The dashboard refuses such a name; one saved before it did is skipped too.
        if (isGenericGameName(game.name)) continue;
        const key = programKey(game.executable);
        if (names.has(key)) add({ key, name: game.name, ...storeOf(key) });
    }
    for (const game of known) {
        for (const program of game.programs.filter((entry) => names.has(entry))) add({ key: program, name: game.name, ...storeOf(program) });
    }
    // Java Edition: the key stays the Java program's own, since that is the
    // process whose sound the device plugin moves to the Games knob.
    const java = seen.find((entry) => entry.minecraft === true && JAVA_PROGRAMS.has(programKey(entry.name)));
    if (java) add({ key: programKey(java.name), name: "Minecraft" });
    // The same Java, run from the official launcher's own runtime folder: it
    // is Minecraft even when no command line or title could be read.
    const bundled = seen.find((entry) => JAVA_PROGRAMS.has(programKey(entry.name)) && inMojangRuntime(entry.path));
    if (bundled) add({ key: programKey(bundled.name), name: "Minecraft" });
    if (folders.length === 0) return found;
    const inFront = [...seen.filter((entry) => entry.foreground !== undefined), ...seen.filter((entry) => entry.foreground === undefined)];
    for (const entry of inFront) {
        const game = entry.path ? storeGameOf(entry.path, folders) : null;
        if (game) add({ key: programKey(entry.name), name: canonicalGameName(game.name), ...(game.store ? { store: game.store } : {}) });
    }
    return found;
}

/** The best of the games running, or null. */
export function matchGame(
    running: Iterable<Seen>,
    custom: readonly CustomGame[] = [],
    known: readonly KnownGame[] = KNOWN_GAMES,
    folders: readonly StoreGame[] = []
): MatchedGame | null {
    return matchGames(running, custom, known, folders)[0] ?? null;
}
/** A listed program, as much of it as tells which file it runs and where it lives. */
export interface ListedProgram {
    readonly label: string;
    readonly path: string;
    readonly launch?: { readonly kind: string; readonly path?: string; };
    readonly target?: string;
    readonly folder?: string;
}

/** What the launcher's "Treat as Game" / "Treat as Application" choices mean to the watcher. */
export interface GameKindRules {
    /** Programs somebody said are games, matched like their own additions. */
    readonly games: readonly CustomGame[];
    /** Program names that are never a game, nor what puts a game in front. */
    readonly notPrograms: ReadonlySet<string>;
    /** Store game folders whose programs are never a game (`storeGameFolders` form). */
    readonly notFolders: readonly string[];
}

export const NO_KIND_RULES: GameKindRules = { games: [], notPrograms: new Set(), notFolders: [] };

/** The program file a listed program starts, when the listing knows it. */
function programFile(listed: ListedProgram): string | null {
    const candidates = [listed.launch?.kind === "exe" ? listed.launch.path : undefined, listed.target, listed.path];
    return candidates.find((file): file is string => typeof file === "string" && /\.exe$/i.test(file.trim())) ?? null;
}

/**
 * The watcher's rules from the choices made in the launcher (`kinds`, by
 * listed path) and the programs listed. A program treated as a game is known by
 * its own file and its listed name; one treated as an application drops its
 * file and, for a store game, everything started from its folder. A choice for
 * a program no longer listed, or one whose file is not known, changes nothing.
 */
export function gameKindRules(listed: readonly ListedProgram[], kinds: ReadonlyMap<string, "game" | "app">): GameKindRules {
    if (kinds.size === 0) return NO_KIND_RULES;
    const games: CustomGame[] = [];
    const notPrograms = new Set<string>();
    const notFolders: string[] = [];
    for (const program of listed) {
        const kind = kinds.get(program.path);
        if (!kind) continue;
        const exe = programFile(program);
        if (kind === "game") {
            if (exe) games.push({ executable: programKey(exe), name: program.label });
            continue;
        }
        if (exe) notPrograms.add(programKey(exe));
        // Through the same filter as a store record, so a choice can never take a whole drive or library out.
        if (program.folder) notFolders.push(...storeGameFolders([{ name: program.label, folder: program.folder }]).map((game) => game.folder));
    }
    return { games, notPrograms, notFolders };
}

/**
 * The installed game a listed program belongs to, or null: the one whose folder
 * holds the program's own folder, the file it starts or the shortcut itself.
 * This is the one answer both the launcher (Game or Application) and the
 * watcher's folders give, whichever source listed the program - a Start menu
 * shortcut, an uninstall entry or the store itself. `folders` is
 * `storeGameFolders` output.
 */
export function listedGame(program: ListedProgram, folders: readonly StoreGame[]): StoreGame | null {
    if (folders.length === 0) return null;
    if (program.folder) {
        const own = folderKey(program.folder);
        const found = folders.find((game) => own === game.folder || own.startsWith(`${game.folder}\\`));
        if (found) return found;
    }
    for (const file of [program.launch?.kind === "exe" ? program.launch.path : undefined, program.target, program.path]) {
        const game = typeof file === "string" && /^[a-z]:[\\/]/i.test(file.trim()) ? storeGameOf(file, folders) : null;
        if (game) return game;
    }
    return null;
}

/** The programs the watcher may count, without those treated as applications. */
export function withoutApplications(seen: readonly RunningProcess[], rules: GameKindRules): RunningProcess[] {
    if (rules.notPrograms.size === 0 && rules.notFolders.length === 0) return [...seen];
    return seen.filter((entry) => {
        if (rules.notPrograms.has(programKey(entry.name))) return false;
        const file = entry.path ? folderKey(entry.path) : null;
        return !file || !rules.notFolders.some((folder) => file.startsWith(`${folder}\\`));
    });
}

/** Run `command` and answer its output. A start the system refuses
 *  (`spawnDenied`) is tried once more from a sure folder with a fresh
 *  environment, see `spawn-guard`. */
export function run(command: string, args: readonly string[]): Promise<string> {
    const once = (fresh: boolean) =>
        new Promise<string>((resolve, reject) => {
            execFile(
                command,
                [...args],
                { windowsHide: true, maxBuffer: 8 * 1024 * 1024, timeout: 10_000, cwd: childCwd(), ...(fresh ? { env: freshEnvironment() } : {}) },
                (error, stdout) => (error ? reject(error) : resolve(stdout))
            );
        });
    return once(false).catch((error: unknown) => (spawnDenied(error) ? once(true) : Promise.reject(error)));
}

/** Every program in `/proc`, and any Minecraft: Java Edition client among them,
 *  each command line read once. */
async function readProc(): Promise<{ names: string[]; minecraft: RunningProcess[]; steam: RunningProcess[] }> {
    const entries = await readdir("/proc").catch(() => [] as string[]);
    const names: string[] = [];
    const minecraft: RunningProcess[] = [];
    const steam: RunningProcess[] = [];
    await Promise.all(
        entries
            .filter((entry) => /^\d+$/.test(entry))
            .map(async (pid) => {
                const raw = await readFile(`/proc/${pid}/cmdline`, "utf8").catch(() => "");
                names.push(...parseCmdline(raw));
                const args = raw.split("\u0000").filter(Boolean);
                const java = minecraftFromArgs(args);
                if (java) minecraft.push(java);
                // The program itself, or the Windows game a compatibility layer runs.
                steam.push(...steamPrograms(args.filter((arg, at) => at === 0 || /\.exe$/i.test(arg.trim()))));
            })
    );
    return { names, minecraft, steam };
}

/** The names of every program running on this computer. */
export async function runningPrograms(platform: NodeJS.Platform = process.platform): Promise<string[]> {
    if (platform === "win32") return parseTasklist(await run("tasklist", ["/fo", "csv", "/nh"]));
    if (platform === "linux") return (await readProc()).names;
    return parsePs(await run("ps", ["-A", "-o", "comm="]));
}

/** The programs of these command words that run from a Steam library, with their path kept: on macOS and Linux that path is what says which game it is. */
export function steamPrograms(words: readonly string[]): RunningProcess[] {
    return words.filter((word) => steamLibraryGame(word) !== null).map((path) => ({ name: programKey(path), path: path.trim() }));
}

/** What the watcher looks at on macOS and Linux: every program's name, and a
 *  Java program flagged when it is Minecraft: Java Edition. On macOS the
 *  command lines are only read when a Java program is running at all. */
async function programsElsewhere(platform: NodeJS.Platform): Promise<Seen[]> {
    if (platform === "linux") {
        const { names, minecraft, steam } = await readProc();
        return [...names, ...minecraft, ...steam];
    }
    const listed = await run("ps", ["-A", "-o", "comm="]);
    const names: Seen[] = [...parsePs(listed), ...steamPrograms(listed.split(/\r?\n/))];
    if (!names.some((entry) => typeof entry === "string" && JAVA_PROGRAMS.has(entry))) return names;
    const minecraft = parsePsMinecraft(await run("ps", ["-A", "-o", "args="]).catch(() => ""));
    return [...names, ...minecraft];
}

/** What a `WindowsLister` starts: PowerShell reading commands from its input.
 *  `fresh` asks for the second try after a refused start: a fresh environment. */
export type SpawnLister = (fresh: boolean) => ChildProcessWithoutNullStreams;

/** The line PowerShell writes after each list, so a reply is known to be whole. */
const LIST_END = "<<polaris-list-end>>";

/** How long one list may take before the shell is taken for stuck; a new
 *  shell gets longer, since its first list waits on the reader being compiled. */
const LIST_TIMEOUT_MS = 10_000;
const FIRST_LIST_TIMEOUT_MS = 30_000;

/** The most one list may print before it is taken for broken (~5000 programs with long paths). */
const MAX_LIST_CHARS = 4 * 1024 * 1024;

/**
 * The reader the shell compiles once: every process's name and the file it was
 * started from, as `name<TAB>path` lines in one string, the program whose
 * window is in front marked `f` in a third column, or `F` when that window
 * covers its whole screen (the desktop itself never counts). The path comes from
 * `QueryFullProcessImageName` with the least access Windows has
 * (`PROCESS_QUERY_LIMITED_INFORMATION`), which answers for nearly every
 * process, elevated games included, and quickly - where PowerShell's own
 * `Path` walks each process's modules and fails on anything elevated. A java
 * or javaw process that is Minecraft: Java Edition (by its command line or
 * window title) gets `m` in a fifth column. One line, with no single quote in
 * it, since it travels inside one.
 */
const READER_TYPE = "PolarisProcessList";
export const READER_SOURCE = [
    "using System;using System.Text;using System.Diagnostics;using System.Collections.Generic;using System.Runtime.InteropServices;using System.Text.RegularExpressions;",
    `public static class ${READER_TYPE}{`,
    "[DllImport(\"ntdll.dll\")]static extern int NtQueryInformationProcess(IntPtr handle,int type,IntPtr buffer,int size,out int needed);",
    "[DllImport(\"kernel32.dll\")]static extern IntPtr OpenProcess(uint access,bool inherit,int id);",
    "[DllImport(\"kernel32.dll\",CharSet=CharSet.Unicode)]static extern bool QueryFullProcessImageName(IntPtr handle,uint flags,StringBuilder name,ref uint size);",
    "[DllImport(\"kernel32.dll\")]static extern bool CloseHandle(IntPtr handle);",
    "[DllImport(\"user32.dll\")]static extern IntPtr GetForegroundWindow();",
    "[DllImport(\"user32.dll\")]static extern uint GetWindowThreadProcessId(IntPtr window,out uint id);",
    "[DllImport(\"user32.dll\")]static extern bool GetWindowRect(IntPtr window,out Box box);",
    "[DllImport(\"user32.dll\")]static extern IntPtr MonitorFromWindow(IntPtr window,uint flags);",
    "[DllImport(\"user32.dll\")]static extern bool GetMonitorInfo(IntPtr monitor,ref Screen info);",
    "[DllImport(\"user32.dll\",CharSet=CharSet.Unicode)]static extern int GetClassName(IntPtr window,StringBuilder name,int size);",
    "[DllImport(\"user32.dll\")]static extern bool EnumWindows(Each f,IntPtr l);",
    "[DllImport(\"user32.dll\")]static extern bool IsWindowVisible(IntPtr w);",
    "[DllImport(\"user32.dll\")]static extern IntPtr GetWindow(IntPtr w,uint cmd);",
    "[DllImport(\"user32.dll\")]static extern int GetWindowLong(IntPtr w,int index);",
    "[DllImport(\"dwmapi.dll\")]static extern int DwmGetWindowAttribute(IntPtr w,uint attribute,out uint value,uint size);",
    "[DllImport(\"kernel32.dll\")]static extern IntPtr CreateToolhelp32Snapshot(uint flags,uint id);",
    "[DllImport(\"kernel32.dll\",CharSet=CharSet.Unicode)]static extern bool Process32FirstW(IntPtr snapshot,ref Entry entry);",
    "[DllImport(\"kernel32.dll\",CharSet=CharSet.Unicode)]static extern bool Process32NextW(IntPtr snapshot,ref Entry entry);",
    "[DllImport(\"kernel32.dll\")]static extern bool GetProcessTimes(IntPtr handle,out long created,out long exited,out long kernel,out long user);",
    "public delegate bool Each(IntPtr w,IntPtr l);",
    "[StructLayout(LayoutKind.Sequential)]public struct Box{public int Left,Top,Right,Bottom;}",
    "[StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)]public struct Entry{public uint Size;public uint Usage;public uint Id;public IntPtr Heap;public uint Module;public uint Threads;public uint Parent;public int Base;public uint Flags;[MarshalAs(UnmanagedType.ByValTStr,SizeConst=260)]public string File;}",
    "[StructLayout(LayoutKind.Sequential)]public struct Screen{public int Size;public Box Monitor;public Box Work;public uint Flags;}",
    // Processes owning a visible, unowned, non-tool window with an area that its own app has not cloaked (DWM cloak 1 or 4;
    // 2 is another virtual desktop) - what the taskbar shows. A tray icon's window is hidden, so it is never one.
    "static HashSet<uint> Shown(){var ids=new HashSet<uint>();EnumWindows((w,l)=>{if(IsWindowVisible(w)&&GetWindow(w,4)==IntPtr.Zero&&(GetWindowLong(w,-20)&0x80)==0){uint c;if(DwmGetWindowAttribute(w,14,out c,4)!=0)c=0;Box b;",
    "if((c&5)==0&&GetWindowRect(w,out b)&&b.Right>b.Left&&b.Bottom>b.Top){uint id;GetWindowThreadProcessId(w,out id);if(id!=0)ids.Add(id);}}return true;},IntPtr.Zero);return ids;}",
    "static long Born(uint id){var h=OpenProcess(0x1000,false,(int)id);if(h==IntPtr.Zero)return 0;long a,b,c,d;var ok=GetProcessTimes(h,out a,out b,out c,out d);CloseHandle(h);return ok?a:0;}",
    // A shown process's parents, up to four, count as shown too (a launcher whose game process owns the window); a parent
    // born after its child is a reused id, not the parent, and ends the walk.
    "static HashSet<uint> Tree(HashSet<uint> shown){var up=new Dictionary<uint,uint>();var s=CreateToolhelp32Snapshot(2,0);if(s!=new IntPtr(-1)){var e=new Entry();e.Size=(uint)Marshal.SizeOf(typeof(Entry));",
    "if(Process32FirstW(s,ref e)){do{up[e.Id]=e.Parent;}while(Process32NextW(s,ref e));}CloseHandle(s);}var all=new HashSet<uint>(shown);",
    "foreach(var id in shown){var child=id;for(var i=0;i<4;i++){uint parent;if(!up.TryGetValue(child,out parent)||parent==0||parent==child)break;var pb=Born(parent);var cb=Born(child);if(pb==0||cb==0||pb>cb)break;all.Add(parent);child=parent;}}return all;}",
    // Minecraft: Java Edition runs as java/javaw, so only those two have their command line (ProcessCommandLineInformation,
    // with the same limited access) and window title checked; neither leaves the reader, only the `m` it decides.
    `static readonly string[] Marks={${MINECRAFT_JAVA_MARKERS.map((mark) => JSON.stringify(mark)).join(",")}};`,
    `static readonly string Title=${JSON.stringify(MINECRAFT_JAVA_TITLE.source)};`,
    "static string Cmd(int id){var h=OpenProcess(0x1000,false,id);if(h==IntPtr.Zero)return \"\";var b=IntPtr.Zero;try{int n;NtQueryInformationProcess(h,60,IntPtr.Zero,0,out n);",
    "if(n<=0||n>70000)return \"\";b=Marshal.AllocHGlobal(n);if(NtQueryInformationProcess(h,60,b,n,out n)!=0)return \"\";int len=Marshal.ReadInt16(b)&0xFFFF;var at=Marshal.ReadIntPtr(b,IntPtr.Size);",
    "return at==IntPtr.Zero?\"\":Marshal.PtrToStringUni(at,len/2);}finally{if(b!=IntPtr.Zero)Marshal.FreeHGlobal(b);CloseHandle(h);}}",
    "static bool Mine(Process p){var k=p.ProcessName.ToLowerInvariant();if(k!=\"java\"&&k!=\"javaw\")return false;",
    "try{var c=Cmd(p.Id).ToLowerInvariant();foreach(var m in Marks)if(c.Contains(m))return true;}catch{}try{return Regex.IsMatch(p.MainWindowTitle.Trim(),Title);}catch{}return false;}",
    "public static string Read(){uint front=0;bool full=false;HashSet<uint> seen=null;",
    "try{var shown=Shown();if(shown.Count>0)seen=Tree(shown);}catch{}",
    "try{var w=GetForegroundWindow();if(w!=IntPtr.Zero){GetWindowThreadProcessId(w,out front);var c=new StringBuilder(64);GetClassName(w,c,64);var k=c.ToString();",
    "if(k!=\"Progman\"&&k!=\"WorkerW\"){Box b;var m=new Screen();m.Size=Marshal.SizeOf(typeof(Screen));",
    "if(GetWindowRect(w,out b)&&GetMonitorInfo(MonitorFromWindow(w,2),ref m))full=b.Left<=m.Monitor.Left&&b.Top<=m.Monitor.Top&&b.Right>=m.Monitor.Right&&b.Bottom>=m.Monitor.Bottom;}}}catch{}",
    "var o=new StringBuilder();foreach(var p in Process.GetProcesses()){string path=\"\";",
    "try{var h=OpenProcess(0x1000,false,p.Id);if(h!=IntPtr.Zero){var s=new StringBuilder(1024);uint n=1024;if(QueryFullProcessImageName(h,0,s,ref n))path=s.ToString();CloseHandle(h);}}catch{}",
    "try{o.Append(p.ProcessName).Append(\"\\t\").Append(path).Append(\"\\t\");if(front!=0&&p.Id==front)o.Append(full?\"F\":\"f\");",
    "if(seen!=null)o.Append(seen.Contains((uint)p.Id)?\"\\tw\":\"\\tn\");if(Mine(p)){if(seen==null)o.Append(\"\\t\");o.Append(\"\\tm\");}o.Append(\"\\n\");}catch{}p.Dispose();}return o.ToString();}}"
].join("");

/** One list: the compiled reader, or the bare names when it could not be compiled. */
const LIST_COMMAND = `if ('${READER_TYPE}' -as [type]) { [${READER_TYPE}]::Read() } else { (Get-Process).ProcessName }; '${LIST_END}'\n`;

/**
 * The quick look device plugin profiles ask for every few seconds, compiled
 * once in the same shell: the file of the program whose window is in front
 * (`f<TAB>path`), and every program Windows says is using the microphone now
 * (`m<TAB>name`). The microphone comes from the privacy settings' own record
 * (`CapabilityAccessManager\ConsentStore\microphone`, the list behind the
 * "is using your microphone" icon): an app is using it while its
 * `LastUsedTimeStop` is 0 after a start. Desktop programs sit under
 * `NonPackaged` with their path's backslashes written as `#`; store apps by
 * their package name. Reading a few registry keys, no process list: ~1 ms.
 *
 * A desktop program counts only while a window of the same file is shown
 * (`m`); one with none is written `b`, and `parseGlance` keeps it only when it
 * is a call app sitting in the tray. Overlay and capture helpers hold the
 * microphone all day with no window (SteelSeries GG's capture and game-sense
 * services on a real machine), which kept "in a meeting" on for good. The
 * windows are listed (EnumWindows) only while such a program is found.
 */
const GLANCE_TYPE = "PolarisGlance";
export const GLANCE_SOURCE = [
    "using System;using System.Text;using System.Collections.Generic;using System.Runtime.InteropServices;using Microsoft.Win32;",
    `public static class ${GLANCE_TYPE}{`,
    "[DllImport(\"kernel32.dll\")]static extern IntPtr OpenProcess(uint access,bool inherit,uint id);",
    "[DllImport(\"kernel32.dll\",CharSet=CharSet.Unicode)]static extern bool QueryFullProcessImageName(IntPtr handle,uint flags,StringBuilder name,ref uint size);",
    "[DllImport(\"kernel32.dll\")]static extern bool CloseHandle(IntPtr handle);",
    "[DllImport(\"user32.dll\")]static extern IntPtr GetForegroundWindow();",
    "[DllImport(\"user32.dll\")]static extern uint GetWindowThreadProcessId(IntPtr window,out uint id);",
    "[DllImport(\"user32.dll\")]static extern bool EnumWindows(Each f,IntPtr l);",
    "[DllImport(\"user32.dll\")]static extern bool IsWindowVisible(IntPtr w);",
    "[DllImport(\"user32.dll\")]static extern IntPtr GetWindow(IntPtr w,uint cmd);",
    "public delegate bool Each(IntPtr w,IntPtr l);",
    "static string PathOf(uint id){var h=OpenProcess(0x1000,false,id);if(h==IntPtr.Zero)return \"\";var s=new StringBuilder(1024);uint n=1024;var ok=QueryFullProcessImageName(h,0,s,ref n);CloseHandle(h);return ok?s.ToString():\"\";}",
    "static HashSet<string> Windowed(){var ids=new HashSet<uint>();EnumWindows((w,l)=>{if(IsWindowVisible(w)&&GetWindow(w,4)==IntPtr.Zero){uint id;GetWindowThreadProcessId(w,out id);if(id!=0)ids.Add(id);}return true;},IntPtr.Zero);",
    "var paths=new HashSet<string>(StringComparer.OrdinalIgnoreCase);foreach(var id in ids){var p=PathOf(id);if(p.Length>0)paths.Add(p);}return paths;}",
    "static void Mic(RegistryKey k,StringBuilder o,List<string> desk,bool packaged){if(k==null)return;foreach(var n in k.GetSubKeyNames()){using(var c=k.OpenSubKey(n)){if(c==null)continue;",
    "if(n==\"NonPackaged\"){Mic(c,o,desk,false);continue;}var a=c.GetValue(\"LastUsedTimeStart\");var b=c.GetValue(\"LastUsedTimeStop\");",
    "if(a is long&&(long)a!=0&&b is long&&(long)b==0){if(packaged)o.Append(\"m\\t\").Append(n).Append(\"\\n\");else desk.Add(n);}}}}",
    "public static string Read(){var o=new StringBuilder();var desk=new List<string>();",
    "try{var w=GetForegroundWindow();uint id=0;if(w!=IntPtr.Zero&&GetWindowThreadProcessId(w,out id)!=0&&id!=0){var h=OpenProcess(0x1000,false,id);",
    "if(h!=IntPtr.Zero){var s=new StringBuilder(1024);uint n=1024;if(QueryFullProcessImageName(h,0,s,ref n))o.Append(\"f\\t\").Append(s.ToString()).Append(\"\\n\");CloseHandle(h);}}}catch{}",
    "try{using(var k=Registry.CurrentUser.OpenSubKey(\"Software\\\\Microsoft\\\\Windows\\\\CurrentVersion\\\\CapabilityAccessManager\\\\ConsentStore\\\\microphone\")){Mic(k,o,desk,true);}}catch{}",
    "try{if(desk.Count>0){var shown=Windowed();foreach(var d in desk)o.Append(shown.Contains(d.Replace((char)35,(char)92))?\"m\\t\":\"b\\t\").Append(d).Append(\"\\n\");}}catch{}",
    "return o.ToString();}}"
].join("");

/**
 * Presses a hotkey for a device button's custom action (`plugins/device-actions.ts`):
 * every key down in order, then up in reverse, through `keybd_event` - the
 * same input a keyboard sends, so the program in front sees a real hotkey.
 * Arrows and the navigation block are extended keys. It takes only key
 * codes, digits and commas, which the caller builds from a validated list.
 */
const KEYS_TYPE = "PolarisKeys";
export const KEYS_SOURCE = [
    "using System;using System.Runtime.InteropServices;",
    `public static class ${KEYS_TYPE}{`,
    "[DllImport(\"user32.dll\")]static extern void keybd_event(byte vk,byte scan,uint flags,UIntPtr extra);",
    "static uint Ext(int k){return (k>=0x21&&k<=0x28)||k==0x2D||k==0x2E?1u:0u;}",
    "public static string Send(string list){var parts=list.Split(new[]{(char)44});var keys=new int[parts.Length];",
    "for(var i=0;i<parts.Length;i++){int k;if(!int.TryParse(parts[i],out k)||k<1||k>254)return \"bad\";keys[i]=k;}",
    "foreach(var k in keys)keybd_event((byte)k,0,Ext(k),UIntPtr.Zero);",
    "for(var i=keys.Length-1;i>=0;i--)keybd_event((byte)keys[i],0,Ext(keys[i])|2u,UIntPtr.Zero);",
    "return \"sent\";}}"
].join("");

/**
 * The media session the Spotify app publishes to Windows (System Media
 * Transport Controls, what the volume flyout shows), awaited through
 * `AsTask` because Windows PowerShell 5.1 cannot await a WinRT call itself.
 * Where WinRT cannot be loaded, `$polarisAsTask` stays empty and the look
 * falls back to the window title.
 */
export const MEDIA_SETUP = [
    "try { Add-Type -AssemblyName System.Runtime.WindowsRuntime -ErrorAction Stop;",
    "$polarisAsTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -like 'IAsyncOperation?1' })[0];",
    "$null = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType = WindowsRuntime];",
    "$null = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties, Windows.Media.Control, ContentType = WindowsRuntime]",
    "} catch { $polarisAsTask = $null }\n",
    "function PolarisAwait($op, $type) { $t = $polarisAsTask.MakeGenericMethod($type).Invoke($null, @($op)); if ($t.Wait(2000)) { $t.Result } else { $null } }\n"
].join(" ");

const MEDIA_TYPE = "Windows.Media.Control.GlobalSystemMediaTransportControlsSession";

/**
 * What the Spotify app is playing, only looked at while it runs: `r` when it
 * does, then `g` with the media session's status, title, artist, album,
 * position and length in milliseconds, or - with no session to read - `t`
 * with each window title it has. Fields are tab-separated; any whitespace in
 * them is folded to one space so a title cannot break a line.
 */
export const SPOTIFY_COMMAND = [
    "$T = [char]9; $p = @(Get-Process -Name Spotify -ErrorAction SilentlyContinue);",
    "if ($p.Count -gt 0) { 'r'; $done = $false;",
    "if ($polarisAsTask) { try {",
    `$m = PolarisAwait ([${MEDIA_TYPE}Manager]::RequestAsync()) ([${MEDIA_TYPE}Manager]); $s = $null;`,
    "if ($m) { $s = @($m.GetSessions() | Where-Object { $_.SourceAppUserModelId -like '*Spotify*' })[0] };",
    `if ($s) { $i = PolarisAwait ($s.TryGetMediaPropertiesAsync()) ([${MEDIA_TYPE}MediaProperties]);`,
    "$b = $s.GetPlaybackInfo(); $l = $s.GetTimelineProperties(); $pos = $l.Position;",
    "if ([string]$b.PlaybackStatus -eq 'Playing' -and $l.LastUpdatedTime.Year -gt 2000) { $pos = $pos + ([DateTimeOffset]::Now - $l.LastUpdatedTime) };",
    "if ($i) { 'g' + $T + [string]$b.PlaybackStatus + $T + ($i.Title -replace '\\s+', ' ') + $T + ($i.Artist -replace '\\s+', ' ') + $T + ($i.AlbumTitle -replace '\\s+', ' ')",
    "+ $T + [int64]$pos.TotalMilliseconds + $T + [int64]($l.EndTime - $l.StartTime).TotalMilliseconds; $done = $true } } } catch { } };",
    "if (-not $done) { foreach ($w in $p) { if ($w.MainWindowTitle) { 't' + $T + ($w.MainWindowTitle -replace '\\s+', ' ') } } } };",
    `'${LIST_END}'\n`
].join(" ");

const GLANCE_COMMAND = `if ('${GLANCE_TYPE}' -as [type]) { [${GLANCE_TYPE}]::Read() }; '${LIST_END}'\n`;

/** What one glance saw: the program in front and the programs using the microphone, each by its file or package name. */
export interface Glance {
    readonly front: string | null;
    readonly microphone: readonly string[];
}

/**
 * Call apps that keep a call going from the tray with no window shown, by
 * program key: the only windowless programs whose microphone is a meeting.
 */
const TRAY_CALL_APPS = new Set(["discord", "zoom", "teams", "ms-teams", "slack", "skype", "telegram", "whatsapp", "signal"]);

/** A glance's lines, read: a desktop program's `#`-written path back to its file, a store app's package name to its name. */
export function parseGlance(text: string): Glance {
    let front: string | null = null;
    const microphone: string[] = [];
    for (const line of text.split(/\r?\n/)) {
        const tab = line.indexOf("\t");
        if (tab !== 1) continue;
        const value = line.slice(2).trim();
        if (!value) continue;
        if (line[0] === "f") front = value;
        else if (line[0] === "m") microphone.push(value.includes("#") ? value.replaceAll("#", "\\") : (value.split("_")[0] ?? value));
        else if (line[0] === "b") {
            const file = value.replaceAll("#", "\\");
            if (TRAY_CALL_APPS.has(pluginProgramKey(file))) microphone.push(file);
        }
    }
    return { front, microphone: microphone.slice(0, 64) };
}

/**
 * The running programs on Windows, read every `CHECK_MS` by one PowerShell that
 * stays open. `tasklist` was measured at 1.2-1.5 s of processor per run on a
 * machine with ~500 processes, every 15 s for as long as the app ran; the open
 * shell answers the same question in ~15 ms. It exits by itself when this app
 * does, since its input closes. A shell that cannot start, or stops answering,
 * gives way to `tasklist` for that look and is started again on the next.
 * Where the reader cannot be compiled (a locked-down PowerShell), the shell
 * still answers with names, and only the store-folder match is lost.
 */
export class WindowsLister {
    private child: ChildProcessWithoutNullStreams | null = null;
    private pending: Promise<RunningProcess[]> | null = null;
    /** The shell answers one question at a time: each waits for the one before it. */
    private turn: Promise<unknown> = Promise.resolve();
    private fresh = false;
    /** The last start was refused by the system: the next is the fresh one. */
    private refused = false;

    constructor(
        private readonly start: SpawnLister = (fresh) =>
            spawn("powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", "-"], {
                windowsHide: true,
                cwd: childCwd(),
                ...(fresh ? { env: freshEnvironment() } : {})
            }),
        private readonly fallback: () => Promise<string[]> = async () => parseTasklist(await run("tasklist", ["/fo", "csv", "/nh"]))
    ) {}

    /**
     * One list; a second asked while one is on its way gets the same answer.
     * `fallback: false` is for a frequent look that would rather miss one than
     * pay for `tasklist`: a shell that does not answer is a rejection instead.
     */
    list(fallback = true): Promise<RunningProcess[]> {
        if (this.pending) return this.pending;
        const asked: Promise<RunningProcess[]> = this.ask(LIST_COMMAND, parseProcessList)
            .catch(async (error: unknown) => {
                this.stop();
                if (!fallback) throw error;
                return (await this.fallback()).map((name) => ({ name }));
            })
            .finally(() => {
                if (this.pending === asked) this.pending = null;
            });
        this.pending = asked;
        return asked;
    }

    /**
     * The program in front and who has the microphone (`GLANCE_SOURCE`), for a
     * look every few seconds. A shell that does not answer is a rejection and
     * is started again on the next ask; there is no fallback that spawns.
     */
    glance(): Promise<Glance> {
        return this.ask(GLANCE_COMMAND, parseGlance).catch((error: unknown) => {
            this.stop();
            throw error;
        });
    }

    /**
     * What the Spotify app is doing (`SPOTIFY_COMMAND`), as the shell wrote it.
     * A shell that does not answer is a rejection, started again on the next ask.
     */
    spotify(): Promise<string> {
        return this.ask(SPOTIFY_COMMAND, (text) => text).catch((error: unknown) => {
            this.stop();
            throw error;
        });
    }

    /** Press `codes` (Windows virtual-key codes, 1-254) as one hotkey. Answers whether the shell sent them. */
    async sendKeys(codes: readonly number[]): Promise<boolean> {
        if (codes.length === 0 || codes.length > 8 || !codes.every((code) => Number.isInteger(code) && code >= 1 && code <= 254)) return false;
        const command = `if ('${KEYS_TYPE}' -as [type]) { [${KEYS_TYPE}]::Send('${codes.join(",")}') }; '${LIST_END}'\n`;
        try {
            return (await this.ask(command, (text) => text.trim())) === "sent";
        } catch {
            this.stop();
            return false;
        }
    }

    stop(): void {
        this.child?.kill();
        this.child = null;
    }

    private shell(): ChildProcessWithoutNullStreams {
        if (this.child && this.child.exitCode === null && !this.child.killed) return this.child;
        const child = this.start(this.refused);
        child.stdout.setEncoding("utf8");
        child.stderr.resume();
        child.on("error", () => undefined);
        // Writes into a shell that never started fail as well; heard here, not thrown.
        child.stdin.on("error", () => undefined);
        child.on("exit", () => {
            if (this.child === child) this.child = null;
        });
        // Names outside the console's code page arrive as themselves.
        child.stdin.write("[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)\n");
        child.stdin.write(`try { Add-Type -TypeDefinition '${READER_SOURCE}' -ErrorAction Stop } catch { }\n`);
        child.stdin.write(`try { Add-Type -TypeDefinition '${GLANCE_SOURCE}' -ErrorAction Stop } catch { }\n`);
        child.stdin.write(`try { Add-Type -TypeDefinition '${KEYS_SOURCE}' -ErrorAction Stop } catch { }\n`);
        child.stdin.write(MEDIA_SETUP);
        this.child = child;
        this.fresh = true;
        return child;
    }

    /**
     * One question, in turn. A shell the system refused to start
     * (`spawnDenied`) is started once more with a fresh environment; refused
     * again, the refusal is said on screen (`reportDenied`) and the question
     * fails as any other that got no answer. An answer clears it.
     */
    private ask<T>(command: string, parse: (text: string) => T): Promise<T> {
        const once = () => this.askNow(command, parse);
        const asked = this.turn.then(() =>
            once()
                .catch((error: unknown) => {
                    if (!spawnDenied(error)) throw error;
                    const second = !this.refused;
                    this.refused = true;
                    this.child = null;
                    if (!second) {
                        reportDenied("games");
                        throw error;
                    }
                    return once().catch((again: unknown) => {
                        if (spawnDenied(again)) reportDenied("games");
                        throw again;
                    });
                })
                .then((answer) => {
                    this.refused = false;
                    reportWorking("games");
                    return answer;
                })
        );
        this.turn = asked.catch(() => undefined);
        return asked;
    }

    private askNow<T>(command: string, parse: (text: string) => T): Promise<T> {
        const child = this.shell();
        const timeout = this.fresh ? FIRST_LIST_TIMEOUT_MS : LIST_TIMEOUT_MS;
        this.fresh = false;
        return new Promise((resolve, reject) => {
            // Chunks are kept apart and only the seam is searched, so a long list is read once, not once per chunk.
            const chunks: string[] = [];
            let size = 0;
            let tail = "";
            const done = (error: Error | null, list = "") => {
                clearTimeout(timer);
                child.stdout.off("data", heard);
                child.off("exit", gone);
                child.off("error", failed);
                if (error) reject(error);
                else resolve(parse(list));
            };
            const heard = (data: string | Buffer) => {
                const chunk = String(data);
                const seam = tail + chunk;
                const at = seam.indexOf(LIST_END);
                if (at !== -1) {
                    const text = chunks.join("") + chunk;
                    return done(null, text.slice(0, size - tail.length + at));
                }
                chunks.push(chunk);
                size += chunk.length;
                tail = seam.slice(-LIST_END.length);
                if (size > MAX_LIST_CHARS) done(new Error("The process list was too long."));
            };
            const gone = () => done(new Error("The process list stopped."));
            // A shell that could not be started at all (`spawn EPERM`) says so at once, not after the timeout.
            const failed = (error: Error) => done(error);
            child.once("error", failed);
            const timer = setTimeout(() => done(new Error("The process list did not answer.")), timeout);
            child.stdout.on("data", heard);
            child.once("exit", gone);
            child.stdin.write(command, (error) => {
                if (error) done(error);
            });
        });
    }
}

let sharedLister: WindowsLister | null = null;

/**
 * The one open shell this app lists programs with on Windows: the game watcher
 * and the device plugins' look for a program holding a device ask the same one,
 * so a second watcher never means a second PowerShell.
 */
export function sharedWindowsLister(): WindowsLister {
    return (sharedLister ??= new WindowsLister());
}

/** The watcher's look: the open shell on Windows, `runningPrograms` elsewhere. */
function watchedPrograms(): () => Promise<readonly Seen[]> {
    if (process.platform !== "win32") return () => programsElsewhere(process.platform);
    return () => sharedWindowsLister().list();
}

/** Every program of the built-in list. */
const LISTED_PROGRAMS: ReadonlySet<string> = new Set(KNOWN_GAMES.flatMap((game) => game.programs));

/** Windows' own programs, never a game. */
const WINDOWS_FOLDER = /^[a-z]:\\windows\\/i;

/** How many looks a game missing from the listing keeps asking for a new one: a
 *  little over the ten minutes a listing is trusted, so one made just before
 *  the game was installed is replaced, and a program no store has stops asking. */
const UNLISTED_LOOKS = 45;

/**
 * Watches for a game and says when it starts, stops, and - while it runs - that
 * it is still running.
 *
 * `onChange` is called with the game, or null when none is running any more; the
 * first check after starting says whichever it is, so the dashboard is told the
 * truth after the app restarts. A check that fails (a command that would not
 * run) changes nothing: not being able to look is not the same as nothing
 * running.
 *
 * `games` is the installed store games as last listed by whoever keeps that
 * list (the launcher's): asked on each look and expected to answer from memory,
 * never to read the stores, so a look stays one process read.
 *
 * The same look says whether a game - or any window covering its screen that
 * is not this app's own - is in front (`onForeground`), on Windows, where the
 * list marks the program in front; elsewhere it is never said to be.
 */
export class GameWatcher {
    private current: RunningGame | null = null;
    private said = 0;
    private custom: readonly CustomGame[] = [];
    private timer: ReturnType<typeof setInterval> | null = null;
    private first = true;
    private programs: readonly string[] = [];
    private readonly unlistedLooks = new Map<string, number>();
    private storeGames: readonly StoreGame[] | null = null;
    private folders: readonly StoreGame[] = [];
    private inFront = false;
    private frontListener: ((busy: boolean) => void) | null = null;
    private kindRules: () => GameKindRules = () => NO_KIND_RULES;

    constructor(
        private readonly onChange: (game: RunningGame | null) => void,
        private readonly list: () => Promise<readonly Seen[]> = watchedPrograms(),
        private readonly games: () => readonly StoreGame[] = () => [],
        /** This app's own program, whose full-screen windows are not somebody playing. */
        private readonly ownPath: string = process.execPath,
        /** Called while a game runs that the listing does not have, so the stores can be read again. */
        private readonly onUnlisted: () => void = () => undefined,
        private readonly engines: EngineGames = new EngineGames()
    ) {}

    /** Told, when it changes, whether a game or a full-screen window is in front. */
    onForeground(listener: (busy: boolean) => void): void {
        this.frontListener = listener;
    }

    /** Whether a game or a full-screen window was in front at the last look. */
    gameInFront(): boolean {
        return this.inFront;
    }

    /** The programs somebody added as games, from the dashboard. */
    setCustomGames(games: readonly CustomGame[]): void {
        this.custom = games;
        // Looked at again now rather than at the next tick, so a game added
        // while it is already running is recognized the moment it is added.
        if (this.timer) void this.check();
    }

    /** The launcher's game and application choices, asked on each look; the answer is expected from memory. */
    setKindRules(rules: () => GameKindRules): void {
        this.kindRules = rules;
        this.lookAgain();
    }

    /** Look now rather than at the next tick, when watching: a choice made in the launcher counts the moment it is made. */
    lookAgain(): void {
        if (this.timer) void this.check();
    }

    /** What is running now, as last seen. */
    running(): RunningGame | null {
        return this.current;
    }

    /** Every program of the games running, as last seen: what a mixer has to know to find their sound. */
    runningPrograms(): readonly string[] {
        return this.programs;
    }

    start(): void {
        if (this.timer) return;
        void this.check();
        this.timer = setInterval(() => void this.check(), CHECK_MS);
    }

    stop(): void {
        if (this.timer) clearInterval(this.timer);
        this.timer = null;
    }

    /** One look. Public for the tests; the timer is what calls it. */
    async check(now: number = Date.now()): Promise<void> {
        let programs: readonly Seen[];
        try {
            programs = await this.list();
        } catch {
            return;
        }
        const rules = this.kindRules();
        const counted = withoutApplications(programs.map((entry): RunningProcess => (typeof entry === "string" ? { name: entry } : entry)), rules);
        const folders = this.storeFolders();
        const shown = playable(counted);
        const known = [...KNOWN_GAMES, ...(await this.unlisted(shown, folders))];
        const keys = new Set<string>();
        const matched = matchGames(shown, [...this.custom, ...rules.games], known, folders, keys);
        this.programs = [...new Set([...keys, ...besideGames(counted, keys, folders)])];
        const found = matched[0] ?? null;
        const also = matched.slice(1, 1 + MAX_ALSO);
        this.followFront(counted, found?.key ?? null);
        const same = found && this.current && found.key === this.current.key && found.name === this.current.name && found.store === this.current.store;
        if (same && this.current) {
            // The others may have changed while this one kept running: the next
            // heartbeat carries them.
            const { also: _before, ...rest } = this.current;
            this.current = { ...rest, ...(also.length > 0 ? { also } : {}) };
            if (now - this.said >= REPEAT_MS) this.say(this.current, now);
            return;
        }
        if (!found && !this.current && !this.first) return;
        this.first = false;
        this.current = found ? { ...found, startedAt: new Date(now).toISOString(), ...(also.length > 0 ? { also } : {}) } : null;
        this.say(this.current, now);
    }

    /**
     * The games running that neither the stores' listing nor the built-in list
     * has, by how they are built or the Steam library they run from. Asks for
     * the stores to be read again while there is one: it is most likely a game
     * installed since, and the store knows its proper name.
     */
    private async unlisted(seen: readonly RunningProcess[], folders: readonly StoreGame[]): Promise<KnownGame[]> {
        let ask = false;
        const found = await Promise.all(seen.map(async ({ name, path, windowed }): Promise<KnownGame | null> => {
            const key = programKey(name);
            if (!path || HELPER.test(key) || LISTED_PROGRAMS.has(key) || storeGameOf(path, folders)) return null;
            if (!/^[a-z]:\\/i.test(path) || windowed === undefined) {
                const steam = steamLibraryGame(path);
                return steam ? { name: steam, programs: [key] } : null;
            }
            if (!windowed || WINDOWS_FOLDER.test(path)) return null;
            const engine = await this.engines.nameOf(path);
            if (engine || inStoreLibrary(path)) {
                const looks = (this.unlistedLooks.get(path) ?? 0) + 1;
                this.unlistedLooks.set(path, looks);
                if (looks <= UNLISTED_LOOKS) ask = true;
            }
            return engine ? { name: engine, programs: [key] } : null;
        }));
        if (ask) this.onUnlisted();
        return found.filter((game): game is KnownGame => game !== null);
    }

    private followFront(programs: readonly Seen[], game: string | null): void {
        const front = programs.find((entry): entry is RunningProcess => typeof entry !== "string" && entry.foreground !== undefined);
        const own = front?.path !== undefined && front.path.toLowerCase() === this.ownPath.toLowerCase();
        const busy = front !== undefined && !own && (front.foreground === "fullscreen" || programKey(front.name) === game);
        if (busy === this.inFront) return;
        this.inFront = busy;
        this.frontListener?.(busy);
    }

    /** The store games ready to compare, made again only when a new listing arrives. */
    private storeFolders(): readonly StoreGame[] {
        const games = this.games();
        if (games !== this.storeGames) {
            this.storeGames = games;
            this.folders = storeGameFolders(games);
        }
        return this.folders;
    }

    private say(game: RunningGame | null, now: number): void {
        this.said = now;
        this.onChange(game);
    }
}
