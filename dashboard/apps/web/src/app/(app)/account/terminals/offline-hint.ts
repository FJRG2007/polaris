import type { TerminalView } from "@/lib/terminal/instances";

export type OfflineHintKey =
    | "controlWithheldHint"
    | "unreachableHint"
    | "offlineHint"
    | "outdatedHint"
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
    terminal: Pick<TerminalView, "controlWithheld" | "reachable" | "lastSeenAt" | "outdated" | "os">
): OfflineHintKey[] {
    if (terminal.controlWithheld) return ["controlWithheldHint"];
    if (!terminal.reachable) return ["unreachableHint"];
    const why = terminal.lastSeenAt
        ? "offlineHint"
        : terminal.outdated
          ? "outdatedHint"
          : "neverConnectedHint";
    return STARTS_AT_LOGIN.has(terminal.os?.toLowerCase() ?? "")
        ? [why, "startAtLoginHint"]
        : [why];
}
