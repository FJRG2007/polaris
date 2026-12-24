/**
 * The artwork of the badges on a code review: severity, category and effort
 * pills, and the merge-risk card.
 *
 * Drawn here as plain SVG so an instance serves its own images. GitHub shows
 * them through its image proxy, which runs no script and loads no font or
 * second file, so each one is self-contained. The names are the ones the run
 * writes into a review (`agent-runtime/utils/reviewRender.ts`).
 *
 * The words are English on purpose: they sit inside a review the run writes in
 * English, on somebody else's repository, read by people with no Polaris
 * account to take a language from.
 */

export type BadgeTheme = "light" | "dark";

type Tone = "red" | "orange" | "yellow" | "blue" | "green" | "gray";

/** Text and accent per theme; the pill's fill is the accent at low opacity. */
const TONES: Record<Tone, Record<BadgeTheme, { accent: string; text: string }>> = {
    red: {
        light: { accent: "#cf222e", text: "#a40e26" },
        dark: { accent: "#f85149", text: "#ffa198" }
    },
    orange: {
        light: { accent: "#bc4c00", text: "#953800" },
        dark: { accent: "#f0883e", text: "#ffc680" }
    },
    yellow: {
        light: { accent: "#9a6700", text: "#7d4e00" },
        dark: { accent: "#d29922", text: "#e3b341" }
    },
    blue: {
        light: { accent: "#0969da", text: "#0550ae" },
        dark: { accent: "#58a6ff", text: "#a5d6ff" }
    },
    green: {
        light: { accent: "#1a7f37", text: "#116329" },
        dark: { accent: "#3fb950", text: "#7ee787" }
    },
    gray: {
        light: { accent: "#6e7781", text: "#424a53" },
        dark: { accent: "#8b949e", text: "#c9d1d9" }
    }
};

/** A 10x10 mark left of a severity's word, so severity never rests on color alone. */
const GLYPHS = {
    octagon: "M3 0h4l3 3v4l-3 3H3L0 7V3z",
    triangle: "M5 0l5 10H0z",
    diamond: "M5 0l5 5-5 5-5-5z",
    dot: "M5 2a3 3 0 110 6 3 3 0 010-6z"
};

interface Pill {
    label: string;
    tone: Tone;
    glyph?: keyof typeof GLYPHS;
}

const PILLS: Record<string, Pill> = {
    "severity-critical": { label: "Critical", tone: "red", glyph: "octagon" },
    "severity-major": { label: "Major", tone: "orange", glyph: "triangle" },
    "severity-minor": { label: "Minor", tone: "yellow", glyph: "diamond" },
    "severity-nit": { label: "Nitpick", tone: "gray", glyph: "dot" },
    "category-security": { label: "Security", tone: "gray" },
    "category-correctness": { label: "Correctness", tone: "gray" },
    "category-data": { label: "Data integrity", tone: "gray" },
    "category-reliability": { label: "Reliability", tone: "gray" },
    "category-performance": { label: "Performance", tone: "gray" },
    "category-maintainability": { label: "Maintainability", tone: "gray" },
    "category-tests": { label: "Tests", tone: "gray" },
    "effort-quick": { label: "Quick fix", tone: "green" },
    "effort-heavy": { label: "Heavy lift", tone: "blue" }
};

const RISKS: Record<string, { level: number; label: string; tone: Tone }> = {
    "risk-1": { level: 1, label: "Minimal", tone: "green" },
    "risk-2": { level: 2, label: "Low", tone: "blue" },
    "risk-3": { level: 3, label: "Moderate", tone: "yellow" },
    "risk-4": { level: 4, label: "High", tone: "orange" },
    "risk-5": { level: 5, label: "Critical", tone: "red" }
};

const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif";

/**
 * Room for a word at 11px semibold. Generous, and `textLength` then pins the
 * word to it, so a reader's fallback font cannot run past the pill.
 */
function textWidth(text: string): number {
    let width = 0;
    for (const char of text) width += /[ilt ]/.test(char) ? 3.5 : /[mw]/i.test(char) ? 9 : 6.4;
    return Math.round(width);
}

function svg(width: number, height: number, title: string, body: string): string {
    return (
        `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" ` +
        `viewBox="0 0 ${width} ${height}" role="img" aria-label="${title}">` +
        `<title>${title}</title><g font-family="${FONT}">${body}</g></svg>`
    );
}

function pill(entry: Pill, theme: BadgeTheme): string {
    const { accent, text } = TONES[entry.tone][theme];
    const label = textWidth(entry.label);
    const left = entry.glyph ? 22 : 9;
    const width = left + label + 9;
    const glyph = entry.glyph
        ? `<path transform="translate(8 5)" fill="${accent}" d="${GLYPHS[entry.glyph]}"/>`
        : "";
    return svg(
        width,
        20,
        entry.label,
        `<rect x="0.5" y="0.5" width="${width - 1}" height="19" rx="6" fill="${accent}" ` +
            `fill-opacity="0.12" stroke="${accent}" stroke-opacity="0.45"/>${glyph}` +
            `<text x="${left}" y="14" font-size="11" font-weight="600" fill="${text}" ` +
            `textLength="${label}" lengthAdjust="spacingAndGlyphs">${entry.label}</text>`
    );
}

/** Five rising bars, filled up to the level, beside the words. */
function riskCard(name: { level: number; label: string; tone: Tone }, theme: BadgeTheme): string {
    const { accent, text } = TONES[name.tone][theme];
    const empty = TONES.gray[theme].accent;
    const bars = [1, 2, 3, 4, 5]
        .map((step) => {
            const height = 6 + step * 4;
            const lit = step <= name.level;
            return (
                `<rect x="${5 + step * 9}" y="${36 - height}" width="6" height="${height}" rx="2" ` +
                `fill="${lit ? accent : empty}" fill-opacity="${lit ? 1 : 0.28}"/>`
            );
        })
        .join("");
    const title = `${name.label} merge risk, level ${name.level} of 5`;
    return svg(
        240,
        46,
        title,
        `<rect x="0.5" y="0.5" width="239" height="45" rx="9" fill="${accent}" fill-opacity="0.08" ` +
            `stroke="${accent}" stroke-opacity="0.4"/>${bars}` +
            `<text x="68" y="21" font-size="14" font-weight="700" fill="${text}">${name.label} merge risk</text>` +
            `<text x="68" y="36" font-size="11" fill="${TONES.gray[theme].accent}">Level ${name.level} of 5</text>`
    );
}

/** The SVG for a badge name, or null for a name there is no badge for. */
export function renderReviewBadge(name: string, theme: BadgeTheme): string | null {
    if (Object.hasOwn(PILLS, name)) return pill(PILLS[name]!, theme);
    if (Object.hasOwn(RISKS, name)) return riskCard(RISKS[name]!, theme);
    return null;
}
