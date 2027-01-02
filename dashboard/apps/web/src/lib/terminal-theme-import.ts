/**
 * A terminal theme somebody brings from the terminal they use: Ghostty and
 * Kitty's `key value` lines, Alacritty's TOML or YAML, and Windows Terminal's
 * JSON. Only colors are read, by name, from a bounded text; the rest of the
 * file is passed over. Pure.
 */

import type { TerminalPalette } from "@/lib/terminal-themes";

export const THEME_TEXT_MAX = 64_000;

const ANSI = ["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white"] as const;

type Slot = keyof TerminalPalette;

const bright = (name: string) => `bright${name[0]!.toUpperCase()}${name.slice(1)}` as Slot;

/** The sixteen colors by their number. */
const NUMBERED: readonly Slot[] = [...ANSI, ...ANSI.map(bright)];

/** What each format calls the rest, without case, dashes or underscores. */
const NAMED: Readonly<Record<string, Slot>> = {
    background: "background",
    foreground: "foreground",
    cursor: "cursor",
    cursorcolor: "cursor",
    cursortext: "cursorAccent",
    cursortextcolor: "cursorAccent",
    selectionbackground: "selectionBackground"
};

/** `#abc`, `#aabbcc`, `0xaabbcc` or `aabbcc` as `#aabbcc`, or null. */
export function colorOf(raw: string): string | null {
    const hex = /^(?:#|0x)?([0-9a-f]{6}|[0-9a-f]{3})(?:ff)?$/i.exec(raw.trim())?.[1]?.toLowerCase();
    if (!hex) return null;
    return `#${hex.length === 3 ? [...hex].map((one) => one + one).join("") : hex}`;
}

function slotOf(section: string, key: string): Slot | null {
    const name = key.toLowerCase().replace(/[-_]/g, "");
    const numbered = /^color(\d{1,2})$/.exec(name);
    if (numbered) return NUMBERED[Number(numbered[1])] ?? null;
    if (section.endsWith("cursor")) return name === "cursor" ? "cursor" : name === "text" ? "cursorAccent" : null;
    if (section.endsWith("selection")) return name === "background" ? "selectionBackground" : null;
    // Alacritty's dim colors share the names of the normal ones.
    if (section.endsWith("dim")) return null;
    // Windows Terminal calls magenta purple.
    const plain = name.replace(/^(bright)?purple$/, "$1magenta");
    const color = ANSI.find((one) => plain === one || plain === `bright${one}`);
    if (color) return plain.startsWith("bright") || section.endsWith("bright") ? bright(color) : color;
    return NAMED[name] ?? null;
}

/** The colors a theme file names, or null when it has no background to draw on. */
export function readTerminalTheme(text: string): TerminalPalette | null {
    const found: Partial<Record<Slot, string>> = {};
    let section = "";
    for (const raw of text.slice(0, THEME_TEXT_MAX).split(/\r?\n|,(?=\s*")/)) {
        const line = raw.trim();
        if (!line || line.startsWith("//") || line.startsWith("# ")) continue;
        const table = /^\[+\s*([\w.-]+)\s*\]+/.exec(line) ?? /^"?([\w-]+)"?\s*:\s*\{?\s*$/.exec(line);
        if (table) {
            section = table[1]!.toLowerCase();
            continue;
        }
        // Ghostty: palette = 4=#1a4bb0
        const palette = /^palette\s*=\s*"?(\d{1,2})\s*=\s*([#\w]+)/i.exec(line);
        const pair = /^[{\s]*"?([\w-]+)"?\s*[:=\s]\s*["']?([#\w]+)/.exec(line);
        const slot = palette ? NUMBERED[Number(palette[1])] : pair ? slotOf(section, pair[1]!) : null;
        const color = colorOf((palette ?? pair)?.[2] ?? "");
        if (slot && color) found[slot] = color;
    }
    return found.background ? { ...found, background: found.background } : null;
}

/** Whether a background is a light one. */
export function isLightColor(hex: string): boolean {
    const [r = 0, g = 0, b = 0] = [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));
    return (r * 299 + g * 587 + b * 114) / 1000 > 140;
}
