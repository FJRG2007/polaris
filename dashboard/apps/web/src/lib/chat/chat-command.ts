/**
 * A message that is a command: a slash, a word, and nothing else - `/online`.
 *
 * Kept apart from what answers one (`game-links`) so the send can ask this of
 * every message without loading the app registry for the ones that are not.
 * Pure, so the composer asks the same questions the server does.
 */

import { appChatCommand } from "@polaris/core";
import { polarMentioned } from "@/components/rich-text/markdown";

/** A command as it is written. */
const COMMAND = /^\/([a-z][a-z0-9_-]{0,31})$/i;

/** The command a message body is, without its slash, or null. */
export function commandIn(body: string): string | null {
    const found = COMMAND.exec(body.trim());
    return found?.[1] ? found[1].toLowerCase() : null;
}

/** The commands Polaris's own apps answer, by what is typed after the slash - see `app-commands`. */
export const APP_COMMAND_NAMES: ReadonlySet<string> = new Set(["polar", "task"]);

/** A body that runs an app command: `/name`, then anything. */
const APP_COMMAND = /^\/([a-z][a-z0-9_-]{0,31})(?:\s+([\s\S]*))?$/i;

/** The app command a message body runs, and what was written after it, or null. */
export function appCommandIn(body: string): { readonly name: string; readonly text: string } | null {
    const found = APP_COMMAND.exec(body.trim());
    const name = found?.[1]?.toLowerCase();
    // Polaris's own, or one an installed app's manifest declares.
    if (!name || !(APP_COMMAND_NAMES.has(name) || appChatCommand(name))) return null;
    return { name, text: (found?.[2] ?? "").trim() };
}

/**
 * The command a message is written as, for drawing it as one: an app command
 * with what follows it, or a message that is only `/name` - a game's
 * `/online`, or one no app answers, which still reads as a command, as
 * Telegram highlights one in a message. Null for anything else.
 */
export function shownCommand(body: string): { readonly name: string; readonly rest: string } | null {
    const app = appCommandIn(body);
    if (app) return { name: app.name, rest: app.text };
    const bare = commandIn(body);
    return bare ? { name: bare, rest: "" } : null;
}

/**
 * Whether a message asks one of Polaris's own apps: an app command (`/polar`,
 * `/task`) or `@polar` named in it. Where apps are off (`apps-off.ts`) such a
 * message is refused, on the server and in the composer alike.
 */
export function asksAnApp(body: string): boolean {
    return appCommandIn(body) !== null || polarMentioned(body);
}
