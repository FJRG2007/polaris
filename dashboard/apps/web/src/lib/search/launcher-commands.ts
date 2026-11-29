/**
 * Launcher commands that take a value: "table 4" opening table 4. An app
 * declares them in its manifest (`launcherCommands`): the words that start one,
 * the row's label with `{value}` where the typed value goes, and one of its own
 * pages with `{value}` in it. Registered by `runtime-apps.ts`, read by the
 * command palette.
 *
 * A command is offered only where the page it opens is: when the page, or the
 * section it sits under, is among the screens search already lists for this
 * reader, so it never opens something the rail beside it leaves out.
 *
 * Client-safe: plain data, no server import.
 */

import type { CommandEntry } from "./entries";
import type { LucideIcon } from "lucide-react";

export interface LauncherCommand {
    readonly app: string;
    /** What starts it, any one of them, compared without case: "table", "mesa". */
    readonly words: readonly string[];
    /** The row, with `{value}` for what was typed: "Open table {value}". */
    readonly label: string;
    /** One of the app's own pages with `{value}` in it: `/x/<id>/...?table={value}`. */
    readonly path: string;
}

/** Each app's commands, by app id; replaced whole on every registration. */
export const APP_LAUNCHER_COMMANDS: Record<string, readonly LauncherCommand[]> = {};

/** The longest value a command takes. */
const MAX_VALUE = 60;

/** The page a path opens before its query, for the gate. */
function pageOf(path: string): string {
    return path.split("?")[0]!.replace(/\/\{value\}.*$/, "");
}

/**
 * The rows the typed query starts, at most one per command: "table 4" with a
 * "table" command is "Open table 4". `navigation` is what search lists for this
 * reader; a command whose page is not under one of those is not offered.
 */
export function launcherCommandEntries(
    query: string,
    navigation: readonly CommandEntry[],
    icon: LucideIcon
): CommandEntry[] {
    const match = /^(\S+)\s+(.+)$/.exec(query.trim());
    if (!match) return [];
    const word = match[1]!.toLowerCase();
    const value = match[2]!.trim().slice(0, MAX_VALUE);
    if (!value) return [];
    const reachable = navigation.map((entry) => entry.href);
    const entries: CommandEntry[] = [];
    for (const [app, commands] of Object.entries(APP_LAUNCHER_COMMANDS)) {
        for (const command of commands) {
            if (!command.words.some((one) => one.toLowerCase() === word)) continue;
            const page = pageOf(command.path);
            if (!reachable.some((href) => page === href || page.startsWith(`${href}/`))) continue;
            entries.push({
                id: `launcher:${app}:${command.path}`,
                label: command.label.replace("{value}", value),
                group: navigation.find((entry) => entry.appId === app || entry.href === page)?.group ?? app,
                href: command.path.replace("{value}", encodeURIComponent(value)),
                icon
            });
        }
    }
    return entries;
}
