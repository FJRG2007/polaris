import { describe, expect, it } from "vitest";
import * as themes from "@/lib/terminal-themes";
import { parseTerminalPrefs } from "@/lib/terminal-prefs";

function luminance(hex: string): number {
    const [r = 0, g = 0, b = 0] = [1, 3, 5].map((at) => {
        const c = parseInt(hex.slice(at, at + 2), 16) / 255;
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

describe("terminal themes", () => {
    it("reads on every light background", () => {
        for (const name of themes.TERMINAL_THEMES.filter(themes.isLightTheme)) {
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
