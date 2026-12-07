/**
 * The design system's colour tokens as every theme a person can pick resolves
 * them (`THEME_IDS`: dark, light, system, midnight, graphite), read from
 * `packages/ui/src/styles/tokens.css` itself, and the WCAG contrast of a text
 * token on a fill token (a tint laid over the surface under it). "system"
 * follows the machine, so it is checked both ways: dark, and the light block
 * it takes under `prefers-color-scheme: light`.
 */

import { join } from "node:path";
import { readFileSync } from "node:fs";
import { THEME_IDS } from "@polaris/core";

type Rgb = readonly [number, number, number];
/** A token's colour and its own alpha (the `-soft` and `-edge` tokens carry one). */
type Colour = { readonly rgb: Rgb; readonly alpha: number };

const css = readFileSync(join(process.cwd(), "../../packages/ui/src/styles/tokens.css"), "utf8");

function block(selector: string): Record<string, Colour> {
    const start = css.indexOf(`${selector} {`);
    if (start < 0) throw new Error(`tokens.css has no ${selector}`);
    const body = css.slice(start, css.indexOf("}", start));
    const out: Record<string, Colour> = {};
    for (const m of body.matchAll(/--([a-z0-9-]+):\s*(?:hsl\()?([0-9.]+) ([0-9.]+)% ([0-9.]+)%(?: \/ ([0-9.]+))?\)?;/g))
        out[m[1]!] = { rgb: hslToRgb(Number(m[2]), Number(m[3]), Number(m[4])), alpha: m[5] ? Number(m[5]) : 1 };
    return out;
}

function hslToRgb(h: number, s: number, l: number): Rgb {
    const sat = s / 100;
    const light = l / 100;
    const k = (n: number) => (n + h / 30) % 12;
    const a = sat * Math.min(light, 1 - light);
    const f = (n: number) => light - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
    return [f(0), f(8), f(4)];
}

const dark = block(":root");
const light = { ...dark, ...block(":root.light") };

/** Every theme a person can pick, by the name the check reports; system appears as both of its faces. */
export const THEMES: Readonly<Record<string, Record<string, Colour>>> = {
    dark,
    light,
    "system (dark machine)": dark,
    "system (light machine)": { ...dark, ...block(":root.system") },
    midnight: { ...dark, ...block(":root.midnight") },
    graphite: { ...dark, ...block(":root.graphite") }
};

/** Every theme id the product offers is covered above. */
export const COVERED_THEMES: readonly string[] = THEME_IDS;

function luminance(rgb: Rgb): number {
    const c = rgb.map((x) => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4));
    return 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
}

function over(top: Rgb, alpha: number, under: Rgb): Rgb {
    return [0, 1, 2].map((i) => top[i]! * alpha + under[i]! * (1 - alpha)) as unknown as Rgb;
}

export function hasToken(theme: Record<string, Colour>, name: string): boolean {
    return theme[name] !== undefined;
}

/**
 * The contrast of `text` on `fill` (at `alpha` times the fill token's own
 * alpha) laid over `surface`, in one theme.
 */
export function tokenContrast(theme: Record<string, Colour>, text: string, fill: string, alpha = 1, surface = "background"): number {
    const t = theme[text];
    const f = theme[fill];
    const s = theme[surface];
    if (!t || !f || !s) throw new Error(`missing token ${!t ? text : !f ? fill : surface}`);
    const ground = over(f.rgb, f.alpha * alpha, s.rgb);
    const ink = over(t.rgb, t.alpha, ground);
    const [hi, lo] = [luminance(ink), luminance(ground)].sort((a, b) => b - a) as [number, number];
    return (hi + 0.05) / (lo + 0.05);
}
