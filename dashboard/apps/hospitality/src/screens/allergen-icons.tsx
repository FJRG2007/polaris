/**
 * How each EU allergen is drawn, defined once: a picture and a color for
 * finding it at a glance, always beside its name (or with the name as its
 * accessible label and tooltip when only the picture fits). The word is what is
 * read, so a picture next to its name is hidden from assistive technology, and
 * nothing is ever told apart by color alone.
 *
 * Pictures are Lucide icons (ISC license), the set the whole dashboard ships.
 * Colors are Tailwind palette steps written out in full so the stylesheet keeps
 * them; `test/hospitality/screens/allergen-tones.test.tsx` measures every pair
 * against WCAG on the light and dark themes.
 */

import { Bean, Check, Droplet, Egg, Fish, Flower2, LeafyGreen, Milk, Nut, Shell, Snail, Sprout, TreeDeciduous, Wheat, Wine, type LucideIcon } from "lucide-react";
import { cn } from "@polaris/ui";
import { ALLERGEN_KEYS, type Allergen } from "../model/allergens";
import { TOUCH } from "./touch";

export const ALLERGEN_ICON: Readonly<Record<Allergen, LucideIcon>> = {
    gluten: Wheat,
    crustaceans: Shell,
    eggs: Egg,
    fish: Fish,
    peanuts: Nut,
    soy: Bean,
    milk: Milk,
    nuts: TreeDeciduous,
    celery: LeafyGreen,
    mustard: Droplet,
    sesame: Sprout,
    sulphites: Wine,
    lupin: Flower2,
    molluscs: Snail
};

export type AllergenTone = {
    /** The Tailwind hue every class below is drawn from. */
    hue: string;
    /** A badge, and a chosen chip: tinted fill, its edge, and text and picture in the hue's dark step (light step on the dark theme). */
    chip: string;
    /** The edge of a chosen chip, firmer than a badge's so the choice reads at once. */
    chosen: string;
    /** The picture alone on the page's own background (a chip not chosen). */
    icon: string;
};

export const ALLERGEN_TONE: Readonly<Record<Allergen, AllergenTone>> = {
    gluten: {
        hue: "amber",
        chip: "border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-200",
        chosen: "border-amber-600 dark:border-amber-400",
        icon: "text-amber-700 dark:text-amber-400"
    },
    crustaceans: {
        hue: "orange",
        chip: "border-orange-300 bg-orange-50 text-orange-800 dark:border-orange-700 dark:bg-orange-950 dark:text-orange-200",
        chosen: "border-orange-600 dark:border-orange-400",
        icon: "text-orange-700 dark:text-orange-400"
    },
    eggs: {
        hue: "yellow",
        chip: "border-yellow-300 bg-yellow-50 text-yellow-800 dark:border-yellow-700 dark:bg-yellow-950 dark:text-yellow-200",
        chosen: "border-yellow-600 dark:border-yellow-400",
        icon: "text-yellow-700 dark:text-yellow-400"
    },
    fish: {
        hue: "blue",
        chip: "border-blue-300 bg-blue-50 text-blue-800 dark:border-blue-700 dark:bg-blue-950 dark:text-blue-200",
        chosen: "border-blue-600 dark:border-blue-400",
        icon: "text-blue-700 dark:text-blue-400"
    },
    peanuts: {
        hue: "rose",
        chip: "border-rose-300 bg-rose-50 text-rose-800 dark:border-rose-700 dark:bg-rose-950 dark:text-rose-200",
        chosen: "border-rose-600 dark:border-rose-400",
        icon: "text-rose-700 dark:text-rose-400"
    },
    soy: {
        hue: "lime",
        chip: "border-lime-300 bg-lime-50 text-lime-800 dark:border-lime-700 dark:bg-lime-950 dark:text-lime-200",
        chosen: "border-lime-600 dark:border-lime-400",
        icon: "text-lime-700 dark:text-lime-400"
    },
    milk: {
        hue: "sky",
        chip: "border-sky-300 bg-sky-50 text-sky-800 dark:border-sky-700 dark:bg-sky-950 dark:text-sky-200",
        chosen: "border-sky-600 dark:border-sky-400",
        icon: "text-sky-700 dark:text-sky-400"
    },
    nuts: {
        hue: "pink",
        chip: "border-pink-300 bg-pink-50 text-pink-800 dark:border-pink-700 dark:bg-pink-950 dark:text-pink-200",
        chosen: "border-pink-600 dark:border-pink-400",
        icon: "text-pink-700 dark:text-pink-400"
    },
    celery: {
        hue: "green",
        chip: "border-green-300 bg-green-50 text-green-800 dark:border-green-700 dark:bg-green-950 dark:text-green-200",
        chosen: "border-green-600 dark:border-green-400",
        icon: "text-green-700 dark:text-green-400"
    },
    mustard: {
        hue: "teal",
        chip: "border-teal-300 bg-teal-50 text-teal-800 dark:border-teal-700 dark:bg-teal-950 dark:text-teal-200",
        chosen: "border-teal-600 dark:border-teal-400",
        icon: "text-teal-700 dark:text-teal-400"
    },
    sesame: {
        hue: "fuchsia",
        chip: "border-fuchsia-300 bg-fuchsia-50 text-fuchsia-800 dark:border-fuchsia-700 dark:bg-fuchsia-950 dark:text-fuchsia-200",
        chosen: "border-fuchsia-600 dark:border-fuchsia-400",
        icon: "text-fuchsia-700 dark:text-fuchsia-400"
    },
    sulphites: {
        hue: "violet",
        chip: "border-violet-300 bg-violet-50 text-violet-800 dark:border-violet-700 dark:bg-violet-950 dark:text-violet-200",
        chosen: "border-violet-600 dark:border-violet-400",
        icon: "text-violet-700 dark:text-violet-400"
    },
    lupin: {
        hue: "purple",
        chip: "border-purple-300 bg-purple-50 text-purple-800 dark:border-purple-700 dark:bg-purple-950 dark:text-purple-200",
        chosen: "border-purple-600 dark:border-purple-400",
        icon: "text-purple-700 dark:text-purple-400"
    },
    molluscs: {
        hue: "indigo",
        chip: "border-indigo-300 bg-indigo-50 text-indigo-800 dark:border-indigo-700 dark:bg-indigo-950 dark:text-indigo-200",
        chosen: "border-indigo-600 dark:border-indigo-400",
        icon: "text-indigo-700 dark:text-indigo-400"
    }
};

/**
 * One allergen as a colored badge: picture and name, or the picture alone
 * (`compact`) with the name as its label and tooltip. `decorative` drops the
 * label when the text beside it already names the allergen.
 */
export function AllergenBadge(props: { allergen: Allergen; name: string; compact?: boolean; decorative?: boolean; className?: string }) {
    const Icon = ALLERGEN_ICON[props.allergen];
    const tone = ALLERGEN_TONE[props.allergen];
    if (props.compact) {
        return (
            <span
                data-allergen={props.allergen}
                role={props.decorative ? undefined : "img"}
                aria-label={props.decorative ? undefined : props.name}
                aria-hidden={props.decorative || undefined}
                title={props.name}
                className={cn("inline-flex size-6 shrink-0 items-center justify-center rounded-full border", tone.chip, props.className)}
            >
                <Icon aria-hidden className="size-3.5" />
            </span>
        );
    }
    return (
        <span data-allergen={props.allergen} className={cn("inline-flex min-w-0 items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium", tone.chip, props.className)}>
            <Icon aria-hidden className="size-3.5 shrink-0" />
            <span className="min-w-0 truncate" title={props.name}>{props.name}</span>
        </span>
    );
}

/** A dish's allergens as compact badges, the whole list as the group's label. */
export function AllergenIcons(props: { allergens: readonly Allergen[]; name: (allergen: Allergen) => string; className?: string }) {
    if (props.allergens.length === 0) return null;
    return (
        <span role="list" aria-label={props.allergens.map(props.name).join(", ")} className={cn("flex min-w-0 flex-wrap gap-1", props.className)}>
            {props.allergens.map((a) => (
                <span role="listitem" key={a} className="flex">
                    <AllergenBadge allergen={a} name={props.name(a)} compact />
                </span>
            ))}
        </span>
    );
}

/**
 * The fourteen allergens as toggle chips: picture, name and color on each; a
 * chosen one takes its color's fill, a firmer edge and a check mark, so the
 * choice reads without telling colors apart.
 */
export function AllergenPicker(props: { value: readonly Allergen[]; onChange: (next: Allergen[]) => void; name: (allergen: Allergen) => string; label?: string; className?: string }) {
    return (
        <div role="group" aria-label={props.label} className={cn("flex min-w-0 flex-wrap gap-1.5", props.className)}>
            {ALLERGEN_KEYS.map((a) => {
                const on = props.value.includes(a);
                const Icon = ALLERGEN_ICON[a];
                const tone = ALLERGEN_TONE[a];
                return (
                    <button
                        key={a}
                        type="button"
                        data-allergen={a}
                        aria-pressed={on}
                        onClick={() => props.onChange(on ? props.value.filter((x) => x !== a) : ALLERGEN_KEYS.filter((k) => k === a || props.value.includes(k)))}
                        className={cn(
                            "flex min-h-8 min-w-0 items-center gap-1.5 rounded-full border px-3 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                            TOUCH,
                            on ? cn(tone.chip, tone.chosen, "font-medium") : "border-border bg-background text-foreground hover:bg-muted"
                        )}
                    >
                        <Icon aria-hidden className={cn("size-4 shrink-0", !on && tone.icon)} />
                        <span className="min-w-0 truncate">{props.name(a)}</span>
                        {on ? <Check aria-hidden className="size-4 shrink-0" /> : null}
                    </button>
                );
            })}
        </div>
    );
}
