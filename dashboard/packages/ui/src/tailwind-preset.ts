/**
 * Shared Tailwind preset. Apps extend this so every surface (dashboard, demo)
 * renders from the same token set defined in tokens.css. Colors reference the
 * CSS variables with the modern `<alpha-value>` slot so opacity utilities work.
 *
 * The scales here are deliberately short. A radius scale with four steps, two
 * shadows and one easing curve is a scale somebody can hold in their head, which
 * is what keeps a hundred screens looking like one product.
 */

import type { Config } from "tailwindcss";
import plugin from "tailwindcss/plugin";
import animate from "tailwindcss-animate";
import { TITLEBAR_SCREENS } from "./shell/titlebar-screens";

/**
 * `safe-p-4`, `safe-px-6`, `safe-py-10`: the padding `p-4` and the rest would
 * give, plus whatever edge a notch, a punch-hole, the status bar or the home
 * indicator takes on that side (the `--safe-*` insets in tokens.css, 0px on a
 * plain screen). For a screen drawn outside the app shell - sign-in, a shared
 * link, an error page - which has no top bar to take the insets for it.
 */
const safePadding = plugin(({ matchUtilities, theme }) => {
    const around = (value: string, side: "top" | "right" | "bottom" | "left") => `calc(${value} + var(--safe-${side}))`;
    matchUtilities(
        {
            "safe-p": (value: string) => ({
                paddingTop: around(value, "top"),
                paddingRight: around(value, "right"),
                paddingBottom: around(value, "bottom"),
                paddingLeft: around(value, "left")
            }),
            "safe-px": (value: string) => ({ paddingRight: around(value, "right"), paddingLeft: around(value, "left") }),
            "safe-py": (value: string) => ({ paddingTop: around(value, "top"), paddingBottom: around(value, "bottom") })
        },
        { values: theme("spacing") }
    );
});

/**
 * `tb-sm:`, `tb-lg:` and the rest: the screen widths, measured on the top bar
 * instead of the window. The bar's frame (`.app-titlebar-frame`) is the window
 * less the desktop app's window buttons, so in a browser these match `sm:` and
 * `lg:` exactly and in the app the bar shows what a browser as wide as the room
 * it has would show. The widths stay in px: the desktop's text size scales the
 * root font, which a rem in a container query would follow.
 *
 * `under-tb-md:` and the rest match anywhere on the page while the bar is
 * narrower than that screen (see `TitlebarWidths`), for the page copy of a
 * control whose bar copy shows at `tb-md:`.
 */
const titlebarWidths = plugin(({ addVariant }) => {
    for (const [name, width] of Object.entries(TITLEBAR_SCREENS)) {
        addVariant(`tb-${name}`, `@container titlebar (min-width: ${width}px)`);
        addVariant(`under-tb-${name}`, `:root[data-titlebar-under~="${name}"] &`);
    }
});

/** `pointer-coarse:`: where the main pointer is a finger, so a control can be
 *  given the room one needs. */
const coarsePointer = plugin(({ addVariant }) => addVariant("pointer-coarse", "@media (pointer: coarse)"));

const withAlpha = (variable: string) => `hsl(var(--${variable}) / <alpha-value>)`;

/**
 * A status's color and the parts a chip is made of - see the Status block in
 * tokens.css. `soft` and `edge` are whole colors with their alpha already in
 * them, set per theme, so they take no opacity modifier: a chip that needs a
 * different tint needs a different token, not a different number at the site.
 */
const status = (name: string) => ({
    DEFAULT: withAlpha(name),
    ink: withAlpha(`${name}-ink`),
    soft: `var(--${name}-soft)`,
    edge: `var(--${name}-edge)`,
    solid: withAlpha(`${name}-solid`),
    foreground: withAlpha(`${name}-foreground`)
});

const preset: Omit<Config, "content"> = {
    darkMode: ["class"],
    theme: {
        extend: {
            colors: {
                // Depth, ground upwards.
                background: withAlpha("background"),
                surface: withAlpha("surface"),
                card: { DEFAULT: withAlpha("card"), hover: withAlpha("card-hover") },
                elevated: withAlpha("elevated"),
                // The highlighted item of a list opened over the page.
                option: { hover: withAlpha("option-hover") },
                // A page being written on, its edge, and the desk around it.
                paper: { DEFAULT: withAlpha("paper"), edge: withAlpha("paper-edge") },
                canvas: withAlpha("canvas"),
                // Text, brightest to faintest. `muted.foreground` is the second
                // step and `foreground.subtle` the third.
                foreground: {
                    DEFAULT: withAlpha("foreground"),
                    subtle: withAlpha("subtle-foreground")
                },
                muted: { DEFAULT: withAlpha("muted"), foreground: withAlpha("muted-foreground") },
                field: withAlpha("field"),
                border: { DEFAULT: withAlpha("border"), strong: withAlpha("border-strong") },
                ring: withAlpha("ring"),
                primary: {
                    DEFAULT: withAlpha("primary"),
                    foreground: withAlpha("primary-foreground")
                },
                accent: {
                    DEFAULT: withAlpha("accent"),
                    foreground: withAlpha("accent-foreground")
                },
                // `bg-success-soft text-success-ink border-success-edge` is a chip;
                // `bg-success-solid text-success-foreground` is a filled badge.
                // Amber and green are light colors here, so what is written on a
                // solid one is dark ink - never `text-background`, which turns
                // white on amber the moment the reader is not in the dark theme.
                success: status("success"),
                warning: status("warning"),
                danger: status("danger")
            },
            // What a bare `border` or `divide-y` is drawn in. Tailwind's own default
            // is a fixed light gray, which on the dark theme is a bright white line
            // around anything that forgot to name its color.
            borderColor: {
                DEFAULT: withAlpha("border")
            },
            // 4/6/8/12px. Anything rounder starts to read as a toy rather than an
            // instrument, and the whole set moves together from --radius.
            borderRadius: {
                sm: "calc(var(--radius) - 4px)",
                md: "calc(var(--radius) - 2px)",
                lg: "var(--radius)",
                xl: "calc(var(--radius) + 4px)"
            },
            boxShadow: {
                popover: "var(--shadow-popover)",
                modal: "var(--shadow-modal)"
            },
            fontFamily: {
                sans: ["var(--font-sans)"],
                mono: ["var(--font-mono)", "ui-monospace", "monospace"]
            },
            transitionTimingFunction: {
                DEFAULT: "var(--ease)",
                ui: "var(--ease)"
            },
            transitionDuration: {
                DEFAULT: "var(--duration)",
                fast: "var(--duration-fast)"
            },
            // The top bar's height, for the panes pinned under it.
            spacing: {
                header: "var(--header-height)"
            },
            height: {
                "below-header": "calc(100dvh - var(--header-height) - var(--header-safe-top))"
            }
        }
    },
    plugins: [animate, safePadding, titlebarWidths, coarsePointer]
};

export default preset;
