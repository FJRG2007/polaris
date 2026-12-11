/**
 * The menu a guest reads from the QR on the table: what this venue sells to
 * someone sitting down, at this venue's prices, right now.
 *
 * - A product of one area's own menu is not on it: the guest menu is the
 *   venue's shared menu (the implicit default area of `area-menu`).
 * - A product sold only for takeaway, or outside its hours, is left out until
 *   it is on again; the page asks every few seconds, so breakfast appears at
 *   eight without anybody touching it.
 * - A product turned off ("86", sold out) for the whole menu or for this venue
 *   stays on the menu marked sold out, so a guest is not left looking for it.
 * - A category with nothing left to show is left out.
 *
 * Nothing here says what a product costs the venue, how it is made, where it is
 * printed or anything about another venue: the result is what the page is sent.
 *
 * Pure.
 */

import { priceAt, readDayPrices } from "./menu-days";
import { allergenList, type Allergen } from "./allergens";
import { z } from "zod";
import { areaItem, type AreaItem } from "./area-menu";
import { clockAt, onSaleNow, readSchedule, venueZone, type Channel } from "./availability";
import type { ModifierChoiceGroup } from "./modifiers";
import { modifierGroupSchema } from "./schemas";
import { selfOrderable } from "./self-order";
import { baseLanguageFor, languagesIn, readTranslations, type MenuLanguage, type MenuTranslations } from "./menu-translations";

export interface PublicMenuCategory {
    readonly id: string;
    readonly name: string;
    readonly color: string;
    readonly imageUrl: string | null;
    readonly translations: MenuTranslations;
}

export interface PublicMenuProduct {
    readonly id: string;
    readonly categoryId: string;
    readonly name: string;
    readonly description: string;
    readonly translations: MenuTranslations;
    /** Cents, this venue's price. */
    readonly price: number;
    readonly imageUrl: string | null;
    readonly allergens: Allergen[];
    readonly soldOut: boolean;
    /** Self-order only: the dish's choices, as typed (`model/modifiers`). */
    readonly groups?: ReadonlyArray<ModifierChoiceGroup & { readonly name: string; readonly options: ReadonlyArray<{ readonly id: string; readonly name: string; readonly price: number }> }>;
    /** Self-order only: false for a dish of a kind the guest asks the waiter for (a set menu). */
    readonly orderable?: boolean;
}

export interface PublicMenu {
    readonly venue: {
        readonly name: string;
        readonly currency: string;
        /** The language the menu was typed in, when the venue's country tells; null otherwise. */
        readonly baseLanguage: MenuLanguage | null;
        /** Every language the guest may switch to: the typed one first, then the translations. */
        readonly languages: MenuLanguage[];
    };
    readonly categories: PublicMenuCategory[];
    readonly products: PublicMenuProduct[];
}

export interface MenuSource {
    readonly venue: { readonly name: string; readonly currency: string; readonly country: string; readonly timeZone: string };
    readonly categories: ReadonlyArray<{ readonly id: string; readonly name: string; readonly color: string; readonly imageUrl: string | null; readonly translations?: unknown; readonly schedule?: unknown }>;
    readonly products: ReadonlyArray<{
        readonly id: string;
        readonly categoryId: string;
        readonly areaId: string | null;
        readonly name: string;
        readonly description: string;
        readonly price: number;
        readonly imageUrl: string | null;
        readonly allergens: readonly unknown[];
        readonly available: boolean;
        readonly schedule: unknown;
        readonly translations?: unknown;
        /** Read with `orderable`: the dish's modifier groups as stored. */
        readonly modifiers?: unknown;
        /** Prices by day and hour (model/menu-days); absent: none. */
        readonly dayPrices?: unknown;
    }>;
    /** This venue's own price and availability per product. */
    readonly overrides: ReadonlyArray<{ readonly productId: string; readonly price: number | null; readonly available: boolean }>;
    /** Where a stored picture is served to a guest; null leaves a picture out. Lets the page never ask for a sign-in. */
    readonly picture: (url: string) => string | null;
    /**
     * How a product is sold where the menu is read, when that is not the
     * venue's shared menu (a table in an area: `lib/pricing` `itemsInArea`).
     * Absent: the shared menu with the venue's overrides.
     */
    readonly item?: (product: { readonly id: string }) => AreaItem | undefined;
    /** The channel the menu is read for: a table's QR is dine-in (the default), the kiosk takeaway. */
    readonly channel?: Channel;
    /** Self-order: each dish carries its choices and whether it is ordered from here. */
    readonly orderable?: boolean;
    /** Self-order: a dish's choices as the guest gets them (shared groups, prices where the table is); absent: its own groups as stored. */
    readonly groupsOf?: (product: { readonly id: string }, price: number) => ModifierChoiceGroup[];
}

const groupsSchema = z.array(modifierGroupSchema).catch([]);

type PublicGroups = NonNullable<PublicMenuProduct["groups"]>;

/** The guest menu of one venue at `at`. Categories and products keep the order they were given in. */
export function projectMenu(source: MenuSource, at: Date | number): PublicMenu {
    const clock = clockAt(at, venueZone(source.venue));
    const overrides = new Map(source.overrides.map((o) => [o.productId, o]));
    const categoryHours = new Map(source.categories.map((c) => [c.id, readSchedule(c.schedule)]));
    const products: PublicMenuProduct[] = [];
    for (const p of source.products) {
        const own = overrides.get(p.id);
        const item = source.item
            ? source.item(p)
            : areaItem({ id: p.id, price: priceAt(p.price, readDayPrices(p.dayPrices), clock), available: p.available, areaId: p.areaId }, null, own ? { price: own.price, available: own.available } : null, null);
        if (!item?.listed) continue;
        if (!onSaleNow(readSchedule(p.schedule), categoryHours.get(p.categoryId), clock, source.channel ?? "dineIn", item.hours)) continue;
        products.push({
            id: p.id,
            categoryId: p.categoryId,
            name: p.name,
            description: p.description,
            translations: readTranslations(p.translations),
            price: item.price,
            imageUrl: p.imageUrl ? source.picture(p.imageUrl) : null,
            allergens: allergenList(p.allergens),
            soldOut: !item.available,
            ...(source.orderable ? { groups: (source.groupsOf?.(p, item.price) ?? groupsSchema.parse(p.modifiers ?? [])) as PublicGroups, orderable: selfOrderable(p) } : {})
        });
    }
    const used = new Set(products.map((p) => p.categoryId));
    const categories: PublicMenuCategory[] = source.categories
        .filter((c) => used.has(c.id))
        .map((c) => ({ id: c.id, name: c.name, color: c.color, imageUrl: c.imageUrl ? source.picture(c.imageUrl) : null, translations: readTranslations(c.translations) }));
    const shown = new Set(categories.map((c) => c.id));
    const kept = products.filter((p) => shown.has(p.categoryId));
    const baseLanguage = baseLanguageFor(source.venue.country);
    const translated = languagesIn([...categories, ...kept]);
    return {
        venue: {
            name: source.venue.name,
            currency: source.venue.currency,
            baseLanguage,
            languages: baseLanguage ? [baseLanguage, ...translated.filter((l) => l !== baseLanguage)] : translated
        },
        categories,
        products: kept
    };
}

/** The products a guest who cannot eat `avoid` is shown: nothing that declares any of them. */
export function withoutAllergens<P extends { readonly allergens: readonly string[] }>(products: readonly P[], avoid: ReadonlySet<string> | readonly string[]): P[] {
    const set = avoid instanceof Set ? avoid : new Set(avoid as readonly string[]);
    if (set.size === 0) return [...products];
    return products.filter((p) => !p.allergens.some((a) => set.has(a)));
}

/** The menu's own pictures, as their address in the app's image route (`/api/hospitality/images?i=<key>`): the key, or null. */
export function storedPictureKey(url: string): string | null {
    const match = /^\/api\/hospitality\/images\?i=([^&#]+)$/.exec(url);
    if (!match?.[1]) return null;
    try {
        return decodeURIComponent(match[1]);
    } catch {
        return null;
    }
}
