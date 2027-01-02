/**
 * Polaris's theme under the names a connector's page reads it by (the MCP Apps
 * style variables), so somebody else's form sits in the chat in its colors.
 * `vars` is the theme as the chat's own drawings are given it. Pure.
 */

const TONES = { info: "--accent", danger: "--bad", success: "--good", warning: "--warning" } as const;

/** Text and heading sizes: size, then line height. */
const SIZES = {
    "text-xs": ["12px", "16px"],
    "text-sm": ["14px", "20px"],
    "text-md": ["16px", "24px"],
    "text-lg": ["18px", "28px"],
    "heading-xs": ["14px", "20px"],
    "heading-sm": ["16px", "24px"],
    "heading-md": ["18px", "28px"],
    "heading-lg": ["20px", "28px"],
    "heading-xl": ["24px", "32px"],
    "heading-2xl": ["30px", "36px"],
    "heading-3xl": ["36px", "40px"]
} as const;

export function appStyle(vars: Readonly<Record<string, string>>): Record<string, string> {
    const of = (name: string) => vars[name] ?? "";
    const faint = (name: string) => `color-mix(in srgb, ${of(name)} 12%, transparent)`;
    const style: Record<string, string> = {
        "--color-background-primary": of("--background"),
        "--color-background-secondary": of("--surface"),
        "--color-background-tertiary": of("--surface"),
        "--color-background-inverse": of("--text"),
        "--color-background-ghost": "transparent",
        "--color-background-disabled": of("--surface"),
        "--color-text-primary": of("--text"),
        "--color-text-secondary": of("--muted"),
        "--color-text-tertiary": of("--muted"),
        "--color-text-inverse": of("--background"),
        "--color-text-disabled": of("--muted"),
        "--color-text-ghost": of("--muted"),
        "--color-border-primary": of("--border"),
        "--color-border-secondary": of("--border"),
        "--color-border-tertiary": of("--border"),
        "--color-border-inverse": of("--text"),
        "--color-border-ghost": "transparent",
        "--color-border-disabled": of("--border"),
        "--color-ring-primary": of("--accent"),
        "--color-ring-secondary": of("--border"),
        "--color-ring-inverse": of("--background"),
        "--font-sans": of("--font"),
        "--font-mono": "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
        "--font-weight-normal": "400",
        "--font-weight-medium": "500",
        "--font-weight-semibold": "600",
        "--font-weight-bold": "700",
        "--border-radius-xs": "4px",
        "--border-radius-sm": "6px",
        "--border-radius-md": "8px",
        "--border-radius-lg": "10px",
        "--border-radius-xl": "14px",
        "--border-radius-full": "9999px",
        "--border-width-regular": "1px",
        "--shadow-hairline": `0 0 0 1px ${of("--border")}`,
        "--shadow-sm": "0 1px 2px rgb(0 0 0 / 0.08)",
        "--shadow-md": "0 4px 12px rgb(0 0 0 / 0.12)",
        "--shadow-lg": "0 12px 32px rgb(0 0 0 / 0.18)"
    };
    for (const [tone, name] of Object.entries(TONES)) {
        style[`--color-background-${tone}`] = faint(name);
        style[`--color-text-${tone}`] = of(name);
        style[`--color-border-${tone}`] = of(name);
        style[`--color-ring-${tone}`] = of(name);
    }
    for (const [name, [size, line]] of Object.entries(SIZES)) {
        style[`--font-${name}-size`] = size;
        style[`--font-${name}-line-height`] = line;
    }
    return style;
}
