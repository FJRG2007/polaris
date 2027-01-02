import { describe, expect, it } from "vitest";
import * as themes from "@/lib/terminal-themes";
import { readTerminalTheme } from "@/lib/terminal-theme-import";
import { parseTerminalPrefs } from "@/lib/terminal-prefs";

function luminance(hex: string): number {
    const [r = 0, g = 0, b = 0] = [1, 3, 5].map((at) => {
        const c = parseInt(hex.slice(at, at + 2), 16) / 255;
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

describe("a theme brought from another terminal", () => {
    const blue = (text: string) => readTerminalTheme(text)?.blue;

    it("reads each format", () => {
        expect(readTerminalTheme("background = 1e1e2e\npalette = 4=#89b4fa\npalette = 12=#abcdef\ncursor-color = f00")).toEqual({
            background: "#1e1e2e",
            blue: "#89b4fa",
            brightBlue: "#abcdef",
            cursor: "#ff0000"
        });
        expect(readTerminalTheme("background #000000\ncolor4 #89b4fa\ncolor0 #111111")).toEqual({
            background: "#000000",
            blue: "#89b4fa",
            black: "#111111"
        });
        const toml = '[colors.primary]\nbackground = "#1e1e2e"\n[colors.normal]\nblue = "#89b4fa"\n[colors.bright]\nblue = "0xabcdef"\n[colors.dim]\nblue = "#000000"';
        expect(readTerminalTheme(toml)).toEqual({ background: "#1e1e2e", blue: "#89b4fa", brightBlue: "#abcdef" });
        expect(blue("colors:\n  primary:\n    background: '#000000'\n  normal:\n    blue: '#89b4fa'")).toBe("#89b4fa");
        const json = JSON.stringify({ name: "x", background: "#000000", brightPurple: "#ff00ff", blue: "#89b4fa" });
        expect(readTerminalTheme(json)).toEqual({ background: "#000000", brightMagenta: "#ff00ff", blue: "#89b4fa" });
    });

    it("refuses a text with no background, and keeps only colors", () => {
        expect(readTerminalTheme("hello = world")).toBeNull();
        const kept = parseTerminalPrefs(JSON.stringify({ themeDark: "own", ownTheme: { background: "red;x" } }));
        expect(kept.ownTheme).toBeNull();
        expect(themes.terminalPalette(kept.themeDark, kept.ownTheme).background).toBe("#0b0e14");
        expect(themes.isLightTheme("own", { background: "#fafafa" })).toBe(true);
    });
});

describe("terminal themes", () => {
    it("reads on every light background", () => {
        for (const name of themes.TERMINAL_THEMES.filter((name) => themes.isLightTheme(name))) {
            const { background, selectionBackground, cursorAccent, cursor, ...text } =
                themes.terminalPalette(name);
            for (const color of Object.values(text)) {
                const ratio = (luminance(background) + 0.05) / (luminance(color) + 0.05);
                expect(ratio, `${name} ${color}`).toBeGreaterThanOrEqual(4.5);
            }
        }
    });

    it("keeps the theme somebody never chose as it was", () => {
        const kept = parseTerminalPrefs('{"themeDark":"nope"}');
        expect(kept.themeDark).toBe("polaris");
        expect(themes.terminalPalette(kept.themeLight)).toEqual({ background: "#0b0e14" });
    });
});
