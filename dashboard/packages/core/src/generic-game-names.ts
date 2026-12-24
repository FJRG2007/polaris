/**
 * Names that are never a game's name: the folder a game keeps its program in
 * (`bin`, `x64`, `Binaries`), and the runtimes many programs run on (`java`,
 * `node`, `python`, `electron`, a JDK). A game named one of these was named
 * after where it sat, not what it is, and "Playing bin" beside somebody's name
 * is a false thing said about them.
 *
 * One list for both sides: the desktop app never names a game one of these, and
 * the server drops a report that does (older desktop apps still send them),
 * leaves them out wherever a stored game is read (playtime is kept, never
 * deleted). Only the name is judged, never the program: a program somebody named
 * themselves - `javaw.exe` called "Minecraft" - is a game they chose.
 *
 * No imports, so the desktop app can bundle it from source.
 */

/** Build and install folders, and runtimes, as a name is compared: lowercased. */
export const GENERIC_GAME_NAMES: readonly string[] = [
    // Folders a game keeps its executable in, named for the build.
    "bin",
    "bin32",
    "bin64",
    "binaries",
    "binary",
    "win32",
    "win64",
    "x86",
    "x64",
    "x86_64",
    "amd64",
    "arm64",
    "windows",
    "windowsnoeditor",
    "wingdk",
    "release",
    "releases",
    "retail",
    "shipping",
    "debug",
    "build",
    "builds",
    "dist",
    "out",
    "game",
    "games",
    "client",
    "launcher",
    "app",
    "apps",
    "application",
    "program",
    "programs",
    "data",
    "content",
    "common",
    "engine",
    "runtime",
    "player",
    "main",
    "default",
    "current",
    "latest",
    "lib",
    "libs",
    // Runtimes and hosts many programs run on.
    "java",
    "javaw",
    "jdk",
    "jre",
    "jre-legacy",
    "openjdk",
    "node",
    "nodejs",
    "deno",
    "bun",
    "python",
    "pythonw",
    "py",
    "pyw",
    "electron",
    "unity",
    "unityplayer",
    "ue4",
    "ue5",
    "unrealengine",
    "dotnet",
    "wine",
    "proton",
    "cmd",
    "conhost",
    "powershell",
    "pwsh",
    "explorer",
    "rundll32",
    "svchost",
    "dllhost"
];

/**
 * A runtime with its version on it: `jdk-21`, `jre1.8.0_401`, `python3.12`,
 * `node22`. Written so PostgreSQL reads it the same (`~`), which is how stored
 * rows are found by it.
 */
export const VERSIONED_RUNTIME_PATTERN =
    "^(jdk|jre|openjdk|java|javaw|python|pythonw|node|nodejs|electron|dotnet|ue)[-_ .]?[0-9][a-z0-9._-]*$|^java-runtime-(alpha|beta|gamma|gamma-snapshot|delta|epsilon)$";

/**
 * The folders the official Minecraft launcher keeps the Java runtimes it
 * downloads in (`runtime/<name>/.../javaw.exe`), from its runtime manifest. A
 * program running from one is Minecraft; the folder is never a game's name.
 */
export const MOJANG_RUNTIME_FOLDERS: readonly string[] = [
    "java-runtime-alpha",
    "java-runtime-beta",
    "java-runtime-gamma",
    "java-runtime-gamma-snapshot",
    "java-runtime-delta",
    "java-runtime-epsilon",
    "jre-legacy"
];

/**
 * The same game under two names: the internal folder or product name a program
 * path gives it, and the name people know it by. Keys are lowercase.
 */
export const GAME_ALIASES: Readonly<Record<string, string>> = {
    fortnitegame: "Fortnite",
    // Rockstar's own short codes, which older desktop apps reported as the name.
    gtav: "Grand Theft Auto V",
    "gtav enhanced": "Grand Theft Auto V Enhanced"
};

/** A game's one display name: the known name for an alias, else the name as given. */
export function canonicalGameName(name: string): string {
    return GAME_ALIASES[name.trim().toLowerCase()] ?? name;
}

const GENERIC = new Set(GENERIC_GAME_NAMES);
const VERSIONED = new RegExp(VERSIONED_RUNTIME_PATTERN);

/** A name as it is compared: trimmed, lowercased, without a trailing `.exe`. */
export function genericNameKey(name: string): string {
    return name
        .trim()
        .toLowerCase()
        .replace(/\.exe$/, "")
        .trim();
}

/** Whether `name` is a folder or runtime rather than a game's name. An empty name is one too. */
export function isGenericGameName(name: string): boolean {
    const key = genericNameKey(name);
    return key === "" || GENERIC.has(key) || VERSIONED.test(key);
}
