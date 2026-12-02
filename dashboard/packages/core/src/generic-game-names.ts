/**
 * Names that are never a game's name: the folder a game keeps its program in
 * (`bin`, `x64`, `Binaries`), and the runtimes many programs run on (`java`,
 * `node`, `python`, `electron`, a JDK). A game named one of these was named
 * after where it sat, not what it is, and "Playing bin" beside somebody's name
 * is a false thing said about them.
 *
 * One list for both sides: the desktop app never names a game one of these, and
 * the server drops a report that does (older desktop apps still send them),
 * leaves them out wherever a stored game is read, and deletes the rows already
 * stored. Only the name is judged, never the program: a program somebody named
 * themselves - `javaw.exe` called "Minecraft" - is a game they chose.
 *
 * No imports, so the desktop app can bundle it from source.
 */

/** Build and install folders, and runtimes, as a name is compared: lowercased. */
export const GENERIC_GAME_NAMES: readonly string[] = [
    // Folders a game keeps its executable in, named for the build.
    "bin", "bin32", "bin64", "binaries", "binary", "win32", "win64", "x86", "x64", "x86_64", "amd64", "arm64",
    "windows", "windowsnoeditor", "wingdk", "release", "releases", "retail", "shipping", "debug", "build", "builds",
    "dist", "out", "game", "games", "client", "launcher", "app", "apps", "application", "program", "programs", "data",
    "content", "common", "engine", "runtime", "player", "main", "default", "current", "latest", "lib", "libs",
    // Runtimes and hosts many programs run on.
    "java", "javaw", "jdk", "jre", "openjdk", "node", "nodejs", "deno", "bun", "python", "pythonw", "py", "pyw",
    "electron", "unity", "unityplayer", "ue4", "ue5", "unrealengine", "dotnet", "wine", "proton",
    "cmd", "conhost", "powershell", "pwsh", "explorer", "rundll32", "svchost", "dllhost"
];

/**
 * A runtime with its version on it: `jdk-21`, `jre1.8.0_401`, `python3.12`,
 * `node22`. Written so PostgreSQL reads it the same (`~`), which is how stored
 * rows are found by it.
 */
export const VERSIONED_RUNTIME_PATTERN = "^(jdk|jre|openjdk|java|javaw|python|pythonw|node|nodejs|electron|dotnet|ue)[-_ .]?[0-9][a-z0-9._-]*$";

const GENERIC = new Set(GENERIC_GAME_NAMES);
const VERSIONED = new RegExp(VERSIONED_RUNTIME_PATTERN);

/** A name as it is compared: trimmed, lowercased, without a trailing `.exe`. */
export function genericNameKey(name: string): string {
    return name.trim().toLowerCase().replace(/\.exe$/, "").trim();
}

/** Whether `name` is a folder or runtime rather than a game's name. An empty name is one too. */
export function isGenericGameName(name: string): boolean {
    const key = genericNameKey(name);
    return key === "" || GENERIC.has(key) || VERSIONED.test(key);
}
