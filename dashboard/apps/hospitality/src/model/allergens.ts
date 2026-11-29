/**
 * The fourteen allergens EU Regulation 1169/2011 (Annex II) requires a menu to
 * declare. Keys are stored; labels come from the catalogs. Aliases are what a
 * spreadsheet typed in English or Spanish may say, folded to lower case with
 * no accents.
 */

export const ALLERGENS = [
    { key: "gluten", aliases: ["cereals", "cereales", "trigo", "wheat"] },
    { key: "crustaceans", aliases: ["crustaceos", "shellfish", "marisco"] },
    { key: "eggs", aliases: ["egg", "huevo", "huevos"] },
    { key: "fish", aliases: ["pescado"] },
    { key: "peanuts", aliases: ["peanut", "cacahuete", "cacahuetes"] },
    { key: "soy", aliases: ["soya", "soja"] },
    { key: "milk", aliases: ["lactose", "lactosa", "leche", "lacteos", "dairy"] },
    { key: "nuts", aliases: ["frutos de cascara", "frutos secos", "tree nuts"] },
    { key: "celery", aliases: ["apio"] },
    { key: "mustard", aliases: ["mostaza"] },
    { key: "sesame", aliases: ["sesamo"] },
    { key: "sulphites", aliases: ["sulfitos", "sulfites", "sulphur dioxide"] },
    { key: "lupin", aliases: ["altramuces", "altramuz"] },
    { key: "molluscs", aliases: ["moluscos"] }
] as const;

export type Allergen = (typeof ALLERGENS)[number]["key"];

export const ALLERGEN_KEYS = ALLERGENS.map((a) => a.key) as [Allergen, ...Allergen[]];

/** Allergen keys in the regulation's order, each once, unknown words dropped (a stored row read back). */
export function allergenList(values: readonly unknown[]): Allergen[] {
    return ALLERGEN_KEYS.filter((key) => values.includes(key));
}

/** What a dish contains that the guests at its check said they cannot eat, in the regulation's order. */
export function allergenClash(contains: readonly string[], avoid: readonly string[]): Allergen[] {
    return ALLERGEN_KEYS.filter((key) => contains.includes(key) && avoid.includes(key));
}
