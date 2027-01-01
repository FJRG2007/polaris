import type { TerminalView } from "@/lib/terminal/instances";

export type OfflineHintKey =
    | "controlWithheldHint"
    | "unreachableHint"
    | "offlineHint"
    | "outdatedHint"
    | "manualUpdateHint"
    | "neverConnectedHint"
    | "startAtLoginHint";

/** Polaris Terminal offers to start at login on these systems only. */
const STARTS_AT_LOGIN = new Set(["windows", "macos"]);

/**
 * What the owner is told about their terminal that is not connected: why, and
 * for one that could connect, how to keep it there after a restart. Starting at
 * login is off by default in the terminal, so without it a restarted computer
 * stays unreachable until somebody opens the app.
 */
export function offlineHintKeys(
    terminal: Pick<TerminalView, "controlWithheld" | "reachable" | "lastSeenAt" | "outdated" | "manualUpdate" | "os">
): OfflineHintKey[] {
    if (terminal.controlWithheld) return ["controlWithheldHint"];
    if (!terminal.reachable) return ["unreachableHint"];
    const why = terminal.lastSeenAt
        ? "offlineHint"
        : terminal.manualUpdate
          ? "manualUpdateHint"
          : terminal.outdated
            ? "outdatedHint"
            : "neverConnectedHint";
    return STARTS_AT_LOGIN.has(terminal.os?.toLowerCase() ?? "")
        ? [why, "startAtLoginHint"]
        : [why];
}

/** Where "Download latest version" goes: the installer for the terminal's
 *  system, or the release itself when the system is not known. */
export function terminalDownloadHref(os: string | null): string {
    const name = os?.toLowerCase() ?? "";
    // "darwin" contains "win", so the Mac is asked first.
    const system = /mac|darwin/.test(name)
        ? "macos"
        : name.startsWith("win")
          ? "windows"
          : name.includes("linux")
            ? "linux"
            : null;
    const route = "/api/polaris/terminal-release";
    return system ? `${route}?os=${system}` : route;
}
