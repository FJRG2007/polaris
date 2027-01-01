/**
 * What a phone's terminal remembers on this device: the person's own keys, the
 * commands sent, the text size and whether 80 columns are kept. Pure but for
 * the storage.
 */

import { z } from "zod";
import { withCtrl } from "@/lib/terminal-keys";
import { readStored, writeStored } from "@/lib/polar/stored";

export const KEYS_MOST = 30;
export const HISTORY_MOST = 100;
export const FONT = { min: 9, max: 22, first: 13 } as const;
export const WIDE_COLS = 80;

const keySchema = z.object({
    id: z.string().min(1).max(40),
    label: z.string().min(1).max(16),
    send: z.string().min(1).max(500),
    /** Press Enter after the text. */
    enter: z.boolean(),
    /** The text is one letter, held with Ctrl. */
    ctrl: z.boolean()
});
export type OwnKey = z.infer<typeof keySchema>;

const prefsSchema = z.object({
    keys: z.array(keySchema).max(KEYS_MOST).catch([]),
    history: z.array(z.string().max(1000)).max(HISTORY_MOST).catch([]),
    font: z.number().int().min(FONT.min).max(FONT.max).catch(FONT.first),
    wide: z.boolean().catch(false)
});
export type TerminalPrefs = z.infer<typeof prefsSchema>;

/** Forgotten with the account (`lib/account-switch`): it holds commands typed. */
export const STORE = "polaris.terminal.phone.v1";
export const NO_PREFS: TerminalPrefs = { keys: [], history: [], font: FONT.first, wide: false };

export function parsePrefs(raw: string | null): TerminalPrefs {
    try {
        const parsed = prefsSchema.safeParse(JSON.parse(raw ?? "null"));
        return parsed.success ? parsed.data : NO_PREFS;
    } catch {
        return NO_PREFS;
    }
}

export const readPrefs = (): TerminalPrefs => parsePrefs(readStored(STORE, "local"));
export const writePrefs = (prefs: TerminalPrefs): void => writeStored(STORE, JSON.stringify(prefs), "local");

/** What one of the person's keys types. */
export function keySends(key: OwnKey): string {
    return (key.ctrl ? withCtrl(key.send[0] ?? "") : key.send) + (key.enter ? "\r" : "");
}

/** The list with the item at `index` one place earlier or later. */
export function moved<T>(list: readonly T[], index: number, by: -1 | 1): T[] {
    const next = [...list];
    const to = index + by;
    if (index < 0 || to < 0 || index >= next.length || to >= next.length) return next;
    [next[index], next[to]] = [next[to]!, next[index]!];
    return next;
}

/**
 * The line being typed, followed from what is sent. Null once it cannot be
 * known any more (a history key, a tab completion): that line is not kept.
 */
export function typedLine(line: string | null, data: string): { line: string | null; sent: string[] } {
    const sent: string[] = [];
    let now = line;
    // A bracketed paste is its text.
    const text = data.replace(/\u001b\[20[01]~/g, "");
    for (const char of text) {
        if (char === "\r") {
            if (now?.trim()) sent.push(now);
            now = "";
        } else if (char === "\u0003" || char === "\u0015") now = "";
        else if (char === "\u007f") now = now === null ? null : now.slice(0, -1);
        else if (char < " ") now = null;
        else now = now === null ? null : (now + char).slice(0, 1000);
    }
    return { line: now, sent };
}

/**
 * The history with a command just sent first. A line the screen did not show
 * back was a password or another secret and is not kept; neither is one that
 * starts with a space, as shells do.
 */
export function remember(history: readonly string[], command: string, onScreen: string): string[] {
    const clean = command.trim();
    if (!clean || command.startsWith(" ") || !onScreen.includes(clean)) return [...history];
    return [clean, ...history.filter((each) => each !== clean)].slice(0, HISTORY_MOST);
}

export function searchHistory(history: readonly string[], query: string): string[] {
    const needle = query.trim().toLowerCase();
    return needle ? history.filter((each) => each.toLowerCase().includes(needle)) : [...history];
}
