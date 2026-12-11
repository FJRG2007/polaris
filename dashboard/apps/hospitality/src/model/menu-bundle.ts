/**
 * A venue's items as one file: its categories, its shared option groups and
 * every product it sells, at the price it sells them, with their options,
 * hours, languages, set menus and buffets. Another venue imports it - in this
 * Polaris or in another one - after a preview, as chains copy a menu to a new
 * location (Toast's multi-location menu copy, Lightspeed's menu import).
 *
 * Products, categories and option groups are keyed by the ids they had where
 * the file was made, so a set menu's dishes, a buffet's products and a combo
 * offer still point at the right item once imported under new ids.
 *
 * The preview compares each item with the destination's menu using the
 * duplicate rule of model/duplicates: the same code, or the same name in the
 * same category at the same price, is the same item and is skipped unless the
 * person says otherwise; a look-alike (the same name at another price, a near
 * name) is shown beside the item it resembles and added unless the person
 * skips it. Nothing is ever merged.
 *
 * Pure.
 */

import { z } from "zod";
import { scheduleSchema } from "./availability";
import { categoryInput, modifierGroupSchema, productInput } from "./schemas";
import { findDuplicates, normalizeName, type Comparable } from "./duplicates";

export const MENU_BUNDLE_FORMAT = "polaris-hospitality-menu";
export const MENU_BUNDLE_VERSION = 1;
export const MENU_BUNDLE_MAX_PRODUCTS = 5000;

const key = z.string().uuid();

export const bundleCategorySchema = categoryInput.omit({ id: true }).extend({ key });
export const bundleModifierSetSchema = z.object({
    key,
    name: z.string().trim().min(1).max(80),
    groups: z.array(modifierGroupSchema).max(20)
});
export const bundleProductSchema = productInput.omit({ id: true, categoryId: true }).extend({ key, category: key, schedule: scheduleSchema.nullable().optional() });

export const menuBundleSchema = z
    .object({
        format: z.literal(MENU_BUNDLE_FORMAT),
        version: z.literal(MENU_BUNDLE_VERSION),
        /** The currency its prices are in; an import into a venue with another one is warned about, not converted. */
        currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/),
        /** The venue it came from, as a label only. */
        venue: z.string().trim().max(80).default(""),
        categories: z.array(bundleCategorySchema).max(500),
        modifierSets: z.array(bundleModifierSetSchema).max(200).default([]),
        products: z.array(bundleProductSchema).max(MENU_BUNDLE_MAX_PRODUCTS)
    })
    .refine((b) => new Set(b.products.map((p) => p.key)).size === b.products.length, { path: ["products"] })
    .refine((b) => new Set(b.categories.map((c) => c.key)).size === b.categories.length, { path: ["categories"] })
    .refine(
        (b) => {
            const categories = new Set(b.categories.map((c) => c.key));
            return b.products.every((p) => categories.has(p.category));
        },
        { path: ["products"], message: "category" }
    );

export type MenuBundle = z.infer<typeof menuBundleSchema>;
export type BundleProduct = MenuBundle["products"][number];
export type BundleCategory = MenuBundle["categories"][number];

/** Reads a file the person picked; null when it is not a menu file of this kind. */
export function readMenuBundle(text: string): MenuBundle | null {
    try {
        const parsed = menuBundleSchema.safeParse(JSON.parse(text));
        return parsed.success ? parsed.data : null;
    } catch {
        return null;
    }
}

/** What an existing item is compared on. */
export interface ExistingItem extends Comparable {
    /** Its price at the destination venue, in cents. */
    readonly price: number;
}

/**
 * - new: nothing on the menu is like it
 * - same: beyond doubt the same item (same code, or same name, category and price), or the very same row
 * - similar: looks like an item already there (same name at another price, or a near name)
 */
export type ImportStatus = "new" | "same" | "similar";

/**
 * - add: write it as a new item
 * - skip: leave it out; a set menu or buffet that offers it offers the matching item instead
 * - price: leave the matching item, at the file's price at the destination venue
 */
export type ImportAction = "add" | "skip" | "price";

export interface PlannedItem {
    readonly key: string;
    readonly name: string;
    readonly category: string;
    readonly price: number;
    readonly status: ImportStatus;
    /** The item it matches or resembles. */
    readonly match: { readonly id: string; readonly name: string; readonly price: number } | null;
    /** What happens with no choice made. */
    readonly action: ImportAction;
    /** What the person may choose for it. */
    readonly actions: readonly ImportAction[];
}

export interface ImportPlan {
    readonly items: readonly PlannedItem[];
    /** Category keys of the file that a category of the menu already covers, and the ones to create. */
    readonly categories: { readonly reuse: Readonly<Record<string, string>>; readonly create: readonly string[] };
    /** The same for shared option groups (matched by name). */
    readonly modifierSets: { readonly reuse: Readonly<Record<string, string>>; readonly create: readonly string[] };
}

/**
 * Compares a file with the destination's menu. `existing` holds every item
 * the destination sells (the shared menu, and the area's own when importing
 * into one), at its price there.
 */
export function planMenuImport(
    bundle: MenuBundle,
    menu: {
        readonly categories: readonly { readonly id: string; readonly name: string }[];
        readonly modifierSets: readonly { readonly id: string; readonly name: string }[];
        readonly products: readonly ExistingItem[];
    }
): ImportPlan {
    const byName = <T extends { id: string; name: string }>(rows: readonly T[]) => {
        const out = new Map<string, string>();
        for (const row of rows) {
            const name = normalizeName(row.name);
            if (name && !out.has(name)) out.set(name, row.id);
        }
        return out;
    };
    const categoryNamed = byName(menu.categories);
    const categoryIds = new Set(menu.categories.map((c) => c.id));
    const reuseCategories: Record<string, string> = {};
    const createCategories: string[] = [];
    for (const c of bundle.categories) {
        const found = categoryIds.has(c.key) ? c.key : categoryNamed.get(normalizeName(c.name));
        if (found) reuseCategories[c.key] = found;
        else createCategories.push(c.key);
    }
    const setNamed = byName(menu.modifierSets);
    const setIds = new Set(menu.modifierSets.map((s) => s.id));
    const reuseSets: Record<string, string> = {};
    const createSets: string[] = [];
    for (const s of bundle.modifierSets) {
        const found = setIds.has(s.key) ? s.key : setNamed.get(normalizeName(s.name));
        if (found) reuseSets[s.key] = found;
        else createSets.push(s.key);
    }
    const categoryLabel = new Map(bundle.categories.map((c) => [c.key, c.name]));
    const byId = new Map(menu.products.map((p) => [p.id, p]));
    const items = bundle.products.map((p): PlannedItem => {
        const base = { key: p.key, name: p.name, category: categoryLabel.get(p.category) ?? "", price: p.price };
        const self = byId.get(p.key);
        // A category the menu does not have yet matches nothing by name, only by code.
        const categoryId = reuseCategories[p.category] ?? `new:${p.category}`;
        const found = self
            ? [{ product: self, reason: "code" as const, score: 1 }]
            : findDuplicates({ categoryId, name: p.name, sku: p.sku }, menu.products, 1);
        const top = found[0];
        if (!top) return { ...base, status: "new", match: null, action: "add", actions: ["add", "skip"] };
        const match = { id: top.product.id, name: top.product.name, price: top.product.price };
        const same = top.reason === "code" || (top.reason === "name" && top.product.price === p.price);
        const repriced = top.product.price !== p.price;
        if (same) {
            return { ...base, status: "same", match, action: "skip", actions: repriced ? ["skip", "price", "add"] : ["skip", "add"] };
        }
        return { ...base, status: "similar", match, action: "add", actions: repriced ? ["add", "skip", "price"] : ["add", "skip"] };
    });
    return {
        items,
        categories: { reuse: reuseCategories, create: createCategories },
        modifierSets: { reuse: reuseSets, create: createSets }
    };
}

/** What a plan is checked by when it is applied: a row that moved since the preview refuses the import. */
export function planSignature(plan: Pick<ImportPlan, "items">): string {
    return plan.items.map((i) => `${i.key}:${i.status}:${i.match?.id ?? ""}:${i.match?.price ?? ""}`).join("|");
}

/** The action each item gets: the person's choice where it is one the item allows, else its default. */
export function resolveActions(plan: Pick<ImportPlan, "items">, choices: Readonly<Record<string, ImportAction>>): Map<string, ImportAction> {
    return new Map(
        plan.items.map((i) => {
            const chosen = choices[i.key];
            return [i.key, chosen && i.actions.includes(chosen) ? chosen : i.action];
        })
    );
}

/** Ids of the file mapped to the destination's: a key missing from `ids` points at nothing there. */
export function remapProductRefs<P extends Pick<BundleProduct, "setMenu" | "buffet" | "upsellId" | "modifierSets">>(
    product: P,
    ids: { readonly products: ReadonlyMap<string, string>; readonly categories: ReadonlyMap<string, string>; readonly modifierSets: ReadonlyMap<string, string> }
): Pick<BundleProduct, "setMenu" | "buffet" | "upsellId" | "modifierSets"> {
    const setMenu = product.setMenu
        ? (() => {
              const courses = product.setMenu.courses
                  .map((course) => {
                      const seen = new Set<string>();
                      const options = course.options.flatMap((o) => {
                          const id = ids.products.get(o.productId);
                          if (!id || seen.has(id)) return [];
                          seen.add(id);
                          return [{ ...o, productId: id }];
                      });
                      return { ...course, options, picks: Math.min(course.picks, options.length) };
                  })
                  .filter((course) => course.options.length > 0);
              return courses.length > 0 ? { ...product.setMenu, courses } : null;
          })()
        : product.setMenu;
    const buffet = product.buffet
        ? {
              ...product.buffet,
              productIds: [...new Set(product.buffet.productIds.flatMap((id) => ids.products.get(id) ?? []))],
              categoryIds: [...new Set(product.buffet.categoryIds.flatMap((id) => ids.categories.get(id) ?? []))]
          }
        : product.buffet;
    return {
        setMenu,
        buffet,
        upsellId: product.upsellId ? (ids.products.get(product.upsellId) ?? null) : product.upsellId,
        modifierSets: product.modifierSets ? [...new Set(product.modifierSets.flatMap((id) => ids.modifierSets.get(id) ?? []))] : product.modifierSets
    };
}

/** The file's name: the venue and the day, safe on every system. */
export function bundleFileName(venue: string, at: Date): string {
    const slug = normalizeName(venue).replace(/\s+/g, "-").slice(0, 40) || "menu";
    return `${slug}-${at.toISOString().slice(0, 10)}.polaris-menu.json`;
}
