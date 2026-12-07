/** Tailwind classes per category or staff color; listed whole so the build keeps them. */
export const SWATCH: Record<string, string> = {
    slate: "bg-slate-500",
    red: "bg-red-500",
    orange: "bg-orange-500",
    amber: "bg-amber-500",
    lime: "bg-lime-500",
    green: "bg-green-600",
    teal: "bg-teal-500",
    sky: "bg-sky-500",
    blue: "bg-blue-600",
    violet: "bg-violet-500",
    pink: "bg-pink-500"
};

/**
 * A product tile in its category's color: a pale fill with an edge of the same
 * hue in daylight, a low tint on the dark theme, ink kept at full contrast.
 * The way Toast and Square color item buttons by group, so a waiter finds
 * drinks by color before reading a word.
 */
export const TILE_TINT: Record<string, string> = {
    slate: "border-slate-200 bg-slate-50 dark:border-slate-500/30 dark:bg-slate-500/10",
    red: "border-red-200 bg-red-50 dark:border-red-500/30 dark:bg-red-500/10",
    orange: "border-orange-200 bg-orange-50 dark:border-orange-500/30 dark:bg-orange-500/10",
    amber: "border-amber-200 bg-amber-50 dark:border-amber-500/30 dark:bg-amber-500/10",
    lime: "border-lime-200 bg-lime-50 dark:border-lime-500/30 dark:bg-lime-500/10",
    green: "border-green-200 bg-green-50 dark:border-green-500/30 dark:bg-green-500/10",
    teal: "border-teal-200 bg-teal-50 dark:border-teal-500/30 dark:bg-teal-500/10",
    sky: "border-sky-200 bg-sky-50 dark:border-sky-500/30 dark:bg-sky-500/10",
    blue: "border-blue-200 bg-blue-50 dark:border-blue-500/30 dark:bg-blue-500/10",
    violet: "border-violet-200 bg-violet-50 dark:border-violet-500/30 dark:bg-violet-500/10",
    pink: "border-pink-200 bg-pink-50 dark:border-pink-500/30 dark:bg-pink-500/10"
};

/**
 * A category's own tile on the order screen: the solid hue with white ink, in
 * both themes. The 700 shade keeps white text at AA (4.5:1 or more) for every
 * hue, so a waiter finds drinks by color and still reads every name.
 */
export const SOLID: Record<string, string> = {
    slate: "border-slate-700 bg-slate-700 text-white",
    red: "border-red-700 bg-red-700 text-white",
    orange: "border-orange-700 bg-orange-700 text-white",
    amber: "border-amber-700 bg-amber-700 text-white",
    lime: "border-lime-700 bg-lime-700 text-white",
    green: "border-green-700 bg-green-700 text-white",
    teal: "border-teal-700 bg-teal-700 text-white",
    sky: "border-sky-700 bg-sky-700 text-white",
    blue: "border-blue-700 bg-blue-700 text-white",
    violet: "border-violet-700 bg-violet-700 text-white",
    pink: "border-pink-700 bg-pink-700 text-white"
};

/** The order a category without a color of its own takes one in: neighbors never share a hue. */
const ROTATION = ["orange", "sky", "green", "violet", "amber", "teal", "pink", "blue", "lime", "red"] as const;

/** A category's color: the one it was given, or one from the rotation by its place in the menu. */
export function categoryColor(categories: readonly { readonly id: string; readonly color?: string | null }[], id: string): string {
    const index = categories.findIndex((c) => c.id === id);
    const own = index >= 0 ? categories[index]!.color : null;
    if (own && own in SWATCH) return own;
    return index >= 0 ? ROTATION[index % ROTATION.length]! : "slate";
}
