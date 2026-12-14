/**
 * Starting other programs when Windows says no.
 *
 * A start refused by the system arrives as `spawn EPERM` / `EACCES` from
 * Node, or as "Access is denied. (0x5)" from `shell.openExternal`. It was
 * seen for every start at once, for over an hour, with no update running
 * (BUG-0398): links, the game watcher's PowerShell and its `tasklist`
 * fallback all failed together. What refused them was not proved; a security
 * product acting on the app's process tree is the likeliest (BUG-0071).
 *
 * What this app can do about it: start the child from a folder that is sure to
 * exist, with only the environment a Windows program needs, and try once more
 * that way before giving up. When that is refused too, the caller says so on
 * screen instead of failing in silence (`reportDenied`).
 */

import { homedir } from "node:os";
import { win32 } from "node:path";
import { existsSync } from "node:fs";

/** What a refused start is called: libuv's names for `ERROR_ACCESS_DENIED`. */
const DENIED_CODES = new Set(["EPERM", "EACCES"]);

/** Whether `error` is the system refusing to start a program. */
export function spawnDenied(error: unknown): boolean {
    if (!(error instanceof Error)) return false;
    const code = (error as NodeJS.ErrnoException).code;
    if (typeof code === "string" && DENIED_CODES.has(code)) return true;
    return /access is denied|\(0x5\)/i.test(error.message);
}

/** The variables a Windows program needs to start and find its own files;
 *  everything else of this app's (Electron's, Node's, a stale `PATH` entry)
 *  is left behind on the second try. */
const KEPT = new Set(
    [
        "SystemRoot", "SystemDrive", "windir", "ComSpec", "PATHEXT", "Path", "TEMP", "TMP", "USERPROFILE", "USERNAME",
        "USERDOMAIN", "HOMEDRIVE", "HOMEPATH", "APPDATA", "LOCALAPPDATA", "ProgramData", "ProgramFiles", "ProgramFiles(x86)",
        "ProgramW6432", "CommonProgramFiles", "CommonProgramFiles(x86)", "PUBLIC", "PROCESSOR_ARCHITECTURE",
        "NUMBER_OF_PROCESSORS", "OS", "PSModulePath", "HOME", "LANG", "USER", "LOGNAME", "SHELL", "XDG_RUNTIME_DIR",
        "DISPLAY", "WAYLAND_DISPLAY", "DBUS_SESSION_BUS_ADDRESS"
    ].map((name) => name.toUpperCase())
);

/** `env` cut down to what a program needs (`KEPT`), names matched as Windows
 *  matches them, without case. The system folders are put back on `Path`. */
export function freshEnvironment(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): NodeJS.ProcessEnv {
    const fresh: NodeJS.ProcessEnv = Object.fromEntries(
        Object.entries(env).filter(([name, value]) => value !== undefined && KEPT.has(name.toUpperCase()))
    );
    if (platform !== "win32") return fresh;
    const root = env.SystemRoot ?? env.SYSTEMROOT ?? "C:\\Windows";
    const system = [win32.join(root, "System32"), root, win32.join(root, "System32", "WindowsPowerShell", "v1.0")];
    const pathName = Object.keys(fresh).find((name) => name.toUpperCase() === "PATH") ?? "Path";
    const entries = (fresh[pathName] ?? "").split(";").filter(Boolean);
    const missing = system.filter((folder) => !entries.some((entry) => entry.toLowerCase() === folder.toLowerCase()));
    fresh[pathName] = [...missing, ...entries].join(";");
    return fresh;
}

/**
 * The folder a child is started in. Left alone, a child starts in this app's
 * own: on Windows that is the version folder Squirrel installed, which an
 * update replaces and later deletes. The user's home is there for as long as
 * they are signed in; the system folder is the last resort.
 */
export function childCwd(env: NodeJS.ProcessEnv = process.env, exists: (path: string) => boolean = existsSync): string {
    const home = homedir();
    if (home && exists(home)) return home;
    return env.SystemRoot ?? env.SYSTEMROOT ?? "/";
}

/** What could not be started, for the words on screen. */
export type DeniedArea = "games";

type DeniedListener = (area: DeniedArea) => void;
const listeners = new Set<DeniedListener>();
/** The areas refused since they last worked: each is said once per stretch. */
const reported = new Set<DeniedArea>();

/** Hear of a refusal that the second try did not get past. */
export function onSpawnDenied(listener: DeniedListener): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

/** A start in `area` was refused even with a fresh environment. Said once
 *  until `reportWorking` hears that the area works again. */
export function reportDenied(area: DeniedArea): void {
    if (reported.has(area)) return;
    reported.add(area);
    for (const listener of listeners) listener(area);
}

/** A start in `area` worked: the next refusal is said again. */
export function reportWorking(area: DeniedArea): void {
    reported.delete(area);
}
