/**
 * The terminal's color themes, one chosen for each way round the page is. A
 * terminal draws on a canvas, so these are values rather than tokens; each
 * light theme's colors clear 4.5:1 on its own background. Pure.
 */

import { isLightColor } from "@/lib/terminal-theme-import";

/** `own` is the one somebody brought (`terminal-theme-import.ts`). */
export const TERMINAL_THEMES = ["polaris", "black", "light", "paper", "own"] as const;

export type TerminalThemeName = (typeof TERMINAL_THEMES)[number];

export interface TerminalPalette {
    readonly background: string;
    readonly foreground?: string;
    readonly cursor?: string;
    readonly cursorAccent?: string;
    readonly selectionBackground?: string;
    readonly black?: string;
    readonly red?: string;
    readonly green?: string;
    readonly yellow?: string;
    readonly blue?: string;
    readonly magenta?: string;
    readonly cyan?: string;
    readonly white?: string;
    readonly brightBlack?: string;
    readonly brightRed?: string;
    readonly brightGreen?: string;
    readonly brightYellow?: string;
    readonly brightBlue?: string;
    readonly brightMagenta?: string;
    readonly brightCyan?: string;
    readonly brightWhite?: string;
}

/** The sixteen colors a light background needs, dark enough to be read on it. */
const ON_LIGHT = {
    foreground: "#1f2328",
    cursor: "#1f2328",
    selectionBackground: "#b6d1f7",
    black: "#1f2328",
    red: "#a81f18",
    green: "#17602a",
    yellow: "#6b4700",
    blue: "#1a4bb0",
    magenta: "#7d2890",
    cyan: "#085c66",
    white: "#4d555e",
    brightBlack: "#57606a",
    brightRed: "#b3261e",
    brightGreen: "#1a6e2e",
    brightYellow: "#7a5200",
    brightBlue: "#1f54c4",
    brightMagenta: "#8a2f9e",
    brightCyan: "#0b6a75",
    brightWhite: "#30363d"
} as const;

const PALETTES: Readonly<Record<Exclude<TerminalThemeName, "own">, TerminalPalette>> = {
    // What the terminal has always looked like: xterm's own colors on Polaris's dark.
    polaris: { background: "#0b0e14" },
    black: { background: "#000000", foreground: "#ffffff" },
    light: { ...ON_LIGHT, background: "#ffffff", cursorAccent: "#ffffff" },
    paper: { ...ON_LIGHT, background: "#f7f3e8", cursorAccent: "#f7f3e8" }
};

export function terminalPalette(name: TerminalThemeName, own?: TerminalPalette | null): TerminalPalette {
    return name === "own" ? (own ?? PALETTES.polaris) : PALETTES[name];
}

/** Whether a theme is a light one, so program colors are held to its contrast. */
export function isLightTheme(name: TerminalThemeName, own?: TerminalPalette | null): boolean {
    if (name === "own") return Boolean(own && isLightColor(own.background));
    return name === "light" || name === "paper";
}
