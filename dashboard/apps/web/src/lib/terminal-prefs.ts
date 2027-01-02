/**
 * How a viewer likes their terminal to look and behave, kept on this browser,
 * and what the terminal does with text a program or a selection hands it. Pure,
 * so it is asserted in a test.
 */

import { z } from "zod";
import { TERMINAL_THEMES, type TerminalPalette } from "@/lib/terminal-themes";

export const TERMINAL_PREFS_KEY = "polaris:terminal-prefs";
/** Told to every terminal on the page when a setting changes. */
export const TERMINAL_PREFS_EVENT = "polaris:terminal-prefs";

export const TERMINAL_FAMILIES = ["system", "menlo", "consolas", "courier"] as const;
export const TERMINAL_CURSORS = ["block", "bar", "underline"] as const;
export const TERMINAL_SCROLLBACK = [1000, 5000, 20000] as const;
export const TERMINAL_LINE_HEIGHTS = [1, 1.2, 1.4] as const;

const FONT_STACK = {
    system: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
    menlo: "Menlo, Monaco, ui-monospace, monospace",
    consolas: "Consolas, 'Cascadia Mono', ui-monospace, monospace",
    courier: "'Courier New', Courier, monospace"
} as const;

const color = z.string().regex(/^#[0-9a-f]{6}$/);
const ownThemeSchema = z
    .object({ background: color })
    .catchall(color)
    .transform((value): TerminalPalette => value);

const prefsSchema = z.object({
    family: z.enum(TERMINAL_FAMILIES).catch("system"),
    cursor: z.enum(TERMINAL_CURSORS).catch("block"),
    blink: z.boolean().catch(true),
    scrollback: z.union([z.literal(1000), z.literal(5000), z.literal(20000)]).catch(5000),
    lineHeight: z.union([z.literal(1), z.literal(1.2), z.literal(1.4)]).catch(1),
    /** The theme while the page is dark, and while it is light. */
    themeDark: z.enum(TERMINAL_THEMES).catch("polaris"),
    themeLight: z.enum(TERMINAL_THEMES).catch("polaris"),
    /** The colors of the `own` theme. */
    ownTheme: ownThemeSchema.nullable().catch(null),
    copyOnSelect: z.boolean().catch(false),
    trimCopy: z.boolean().catch(false),
    rightClickPaste: z.boolean().catch(false),
    optionIsMeta: z.boolean().catch(false),
    /** A program writing the clipboard (OSC 52). Off until somebody says so;
     *  reading it is never answered. */
    programCopy: z.boolean().catch(false)
});
export type TerminalPrefs = z.infer<typeof prefsSchema>;

export const DEFAULT_TERMINAL_PREFS: TerminalPrefs = prefsSchema.parse({});

export function parseTerminalPrefs(raw: string | null): TerminalPrefs {
    try {
        const read = prefsSchema.safeParse(JSON.parse(raw ?? "{}"));
        return read.success ? read.data : DEFAULT_TERMINAL_PREFS;
    } catch {
        return DEFAULT_TERMINAL_PREFS;
    }
}

export function fontStack(family: TerminalPrefs["family"]): string {
    return FONT_STACK[family];
}

/** A selection without the blanks at the end of its lines and the indentation
 *  every one of them shares. */
export function trimSelection(text: string): string {
    const lines = text.split("\n").map((line) => line.trimEnd());
    const indents = lines
        .filter((line) => line !== "")
        .map((line) => line.length - line.trimStart().length);
    const shared = indents.length > 0 ? Math.min(...indents) : 0;
    return lines.map((line) => line.slice(shared)).join("\n");
}

/** The most a program may put on the clipboard at once, decoded. */
export const PROGRAM_COPY_MAX = 100_000;

/**
 * The text an OSC 52 sequence asks to put on the clipboard, or null: a request
 * to READ it (`?`), an empty one, one past the ceiling and anything that is not
 * base64 of UTF-8 all answer null, and nothing is ever written back to the
 * program.
 */
export function osc52Text(data: string): string | null {
    const at = data.indexOf(";");
    if (at === -1) return null;
    const payload = data.slice(at + 1);
    // Four bytes a character at most, and four characters of base64 for three bytes.
    if (!payload || payload === "?" || payload.length > (PROGRAM_COPY_MAX * 16) / 3) return null;
    try {
        const bytes = Uint8Array.from(atob(payload), (one) => one.charCodeAt(0));
        const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
        return text && text.length <= PROGRAM_COPY_MAX ? text : null;
    } catch {
        return null;
    }
}

const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

/** A title a program gave its terminal, fit to be shown: one line, bounded. */
export function programTitle(title: string): string {
    return title.replace(HIDDEN, "").trim().slice(0, 80);
}
