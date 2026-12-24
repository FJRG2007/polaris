/**
 * Every input the Hospitality screens send, validated before any work. Text is
 * trimmed before it is checked; amounts are integer cents.
 */

import { z } from "zod";
import { ALLERGEN_KEYS } from "./allergens";
import { BULK_KINDS, ROUNDING_RULES } from "./bulk-price";
import { IMPORT_FIELDS, IMPORT_SOURCES } from "./catalog-import";
import { TAX_CLASSES } from "./tax-presets";
import { limitsSchema } from "./discount-limits";
import { tenderList, tipPercentList } from "./tenders";
import { STAFF_MODES } from "./staff-mode";
import { tipPoolSchema } from "./tip-pool";
import { translationsSchema } from "./menu-translations";
import { logoRastersSchema } from "./logo-raster";
import { setMenuSchema } from "./set-menus";
import { buffetSchema } from "./buffet";
import { dayPricesSchema } from "./menu-days";
import { scheduleSchema } from "./availability";
import { MAX_PREP_MINUTES } from "./fire-by-prep";

const name = (max: number) => z.string().trim().min(1).max(max);
const cents = z.number().int().min(0).max(100_000_000);
const id = z.string().uuid();
/** A picture the app's image route stored, or a web address; empty is none. */
const pictureUrl = z
    .string()
    .trim()
    .max(500)
    .nullable()
    .default(null)
    .transform((v) => v || null)
    .refine((v) => v === null || /^(https?:\/\/|\/)/i.test(v));

export const CATEGORY_COLORS = [
    "slate",
    "red",
    "orange",
    "amber",
    "lime",
    "green",
    "teal",
    "sky",
    "blue",
    "violet",
    "pink"
] as const;

/** The icons a category can carry on the order screen (lucide names); "utensils" is the default every category already has. */
export const CATEGORY_ICONS = [
    "utensils",
    "coffee",
    "cup-soda",
    "beer",
    "wine",
    "martini",
    "glass-water",
    "croissant",
    "sandwich",
    "salad",
    "soup",
    "pizza",
    "beef",
    "fish",
    "egg-fried",
    "cake-slice",
    "ice-cream-cone",
    "baby"
] as const;
export type CategoryIcon = (typeof CATEGORY_ICONS)[number];

/** "ES", "ES-CN" (a region with its own tax), or "" (not set). */
export const COUNTRY = /^([A-Z]{2}(-[A-Z0-9]{1,3})?)?$/;

/** A venue's own reasons, one tap each on the void and comp dialogs: trimmed, no repeats, at most 12. */
export const reasonList = z
    .array(z.string().trim().min(1).max(60))
    .max(12)
    .transform((all) =>
        all.filter((r, i) => all.findIndex((x) => x.toLowerCase() === r.toLowerCase()) === i)
    );

/** The most a ticket's closing text holds: the printer prints six lines of it, at most 240 characters. */
export const FOOTER_MAX = 240;
export const FOOTER_LINES = 6;

/** A ticket's closing text as it prints: each line trimmed, blank lines dropped, one newline between. */
export function normalFooter(text: string): string {
    return text
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
        .join("\n");
}

/** Whether a normalized footer fits the ticket. */
export function footerFits(text: string): boolean {
    return text.length <= FOOTER_MAX && (text === "" || text.split("\n").length <= FOOTER_LINES);
}

const ticketFooter = z
    .string()
    .max(FOOTER_MAX * 2)
    .transform(normalFooter)
    .refine(footerFits)
    .default("");

/** Where a venue's logo is stored: one of the app's own pictures, never a link elsewhere. */
export const VENUE_LOGO_PREFIX = "/api/hospitality/images?i=";

export const venueInput = z.object({
    id: id.nullable(),
    name: name(80),
    businessName: z.string().trim().max(120).default(""),
    taxId: z.string().trim().max(32).default(""),
    address: z.string().trim().max(240).default(""),
    // Left out by an older screen: the venue keeps its contact details and logo.
    phone: z.string().trim().max(40).optional(),
    email: z
        .string()
        .trim()
        .toLowerCase()
        .max(160)
        .pipe(z.union([z.literal(""), z.string().email()]))
        .optional(),
    website: z.string().trim().max(200).optional(),
    logo: z
        .string()
        .trim()
        .max(500)
        .refine((url) => url === "" || url.startsWith(VENUE_LOGO_PREFIX))
        .optional(),
    /** The logo in printer dots per paper width (model/logo-raster), made where the logo was chosen. */
    logoRaster: logoRastersSchema.nullable().optional(),
    currency: z
        .string()
        .trim()
        .toUpperCase()
        .regex(/^[A-Z]{3}$/)
        .default("EUR"),
    footer: ticketFooter,
    ticketPrefix: z
        .string()
        .trim()
        .toUpperCase()
        .regex(/^[A-Z0-9]{1,4}$/)
        .default("T"),
    // Left out by an older screen: the venue keeps its full-invoice series and request window.
    invoicePrefix: z
        .string()
        .trim()
        .toUpperCase()
        .regex(/^[A-Z0-9]{1,3}$/)
        .optional(),
    invoiceRequestDays: z.number().int().min(0).max(366).nullable().optional(),
    // Left out by an older screen: the venue keeps what it has.
    country: z.string().trim().toUpperCase().regex(COUNTRY).optional(),
    taxRates: z.record(z.enum(TAX_CLASSES), z.number().int().min(0).max(10_000)).optional(),
    pricesIncludeTax: z.boolean().optional(),
    cashRoundingCents: z
        .union([z.literal(0), z.literal(5), z.literal(10), z.literal(50), z.literal(100)])
        .optional(),
    freeAfterPaying: z.boolean().optional(),
    voidReasons: reasonList.optional(),
    compReasons: reasonList.optional(),
    discountLimits: limitsSchema.optional(),
    staffMode: z.enum(STAFF_MODES).optional(),
    // Left out by an older screen: the venue keeps its tenders and tip settings.
    tenders: tenderList.optional(),
    tipsEnabled: z.boolean().optional(),
    tipPercents: tipPercentList.optional(),
    // Left out by an older screen: the venue keeps how it shares tips.
    tipPool: tipPoolSchema.optional(),
    // The organization it belongs to (null: none, every shelf). Left out: it keeps the one it has.
    orgId: z.string().uuid().nullable().optional()
});
export type VenueInput = z.infer<typeof venueInput>;

export const categoryInput = z.object({
    id: id.nullable(),
    name: name(80),
    color: z.enum(CATEGORY_COLORS).default("slate"),
    // Left out: a new category starts at the route its name suggests (drinks at the bar,
    // model/stations defaultRoute), one that exists keeps its own.
    station: z.string().trim().min(1).max(40).optional(),
    // Left out by an older screen: the category keeps its picture and translations.
    imageUrl: pictureUrl.optional(),
    translations: translationsSchema.optional(),
    // Left out by an older screen: the category keeps its icon and its hours.
    icon: z.enum(CATEGORY_ICONS).optional(),
    schedule: scheduleSchema.nullable().optional(),
    // Shared option groups every product in it offers. Left out by an older screen: kept as they are.
    modifierSets: z
        .array(id)
        .max(10)
        .refine((ids) => new Set(ids).size === ids.length)
        .optional()
});
export type CategoryInput = z.infer<typeof categoryInput>;

const optionPrice = z.number().int().min(-100_000).max(100_000);

/** One option of a group. Every field after the price is optional, so options saved before them read the same (model/modifiers). */
export const modifierOptionSchema = z.object({
    id: z.string().min(1).max(40),
    name: name(60),
    price: optionPrice,
    remove: z.boolean().optional(),
    station: z
        .string()
        .trim()
        .max(40)
        .nullable()
        .optional()
        .transform((v) => v || undefined),
    allergens: z.array(z.enum(ALLERGEN_KEYS)).max(14).optional(),
    /** Keyed by an area's or a venue's id. */
    prices: z
        .record(id, optionPrice)
        .optional()
        .refine((p) => p === undefined || Object.keys(p).length <= 50),
    /** "Other": the waiter types what the guest asked for (model/modifiers). */
    other: z.boolean().optional()
});

export const modifierGroupSchema = z
    .object({
        id: z.string().min(1).max(40),
        name: name(60),
        min: z.number().int().min(0).max(20),
        max: z.number().int().min(1).max(20),
        options: z.array(modifierOptionSchema).min(1).max(40),
        repeat: z.boolean().optional(),
        free: z.number().int().min(0).max(20).optional(),
        when: z
            .string()
            .min(1)
            .max(40)
            .nullable()
            .optional()
            .transform((v) => v || undefined)
    })
    .refine((g) => g.min <= g.max, { path: ["min"] });
export type ModifierGroup = z.infer<typeof modifierGroupSchema>;

export const productInput = z.object({
    id: id.nullable(),
    categoryId: id,
    name: name(120),
    description: z.string().trim().max(500).default(""),
    price: cents,
    taxRateBp: z.number().int().min(0).max(10_000),
    /** The venue's class ("reduced"...) it pays; null keeps the fixed `taxRateBp`. */
    taxClass: z.enum(TAX_CLASSES).nullable().default(null),
    allergens: z.array(z.enum(ALLERGEN_KEYS)).max(14).default([]),
    sku: z
        .string()
        .trim()
        .max(64)
        .nullable()
        .default(null)
        .transform((v) => v || null),
    station: z
        .string()
        .trim()
        .max(40)
        .nullable()
        .default(null)
        .transform((v) => v || null),
    /** Minutes it takes to make, for firing by prep time (model/fire-by-prep); null: not timed. Left out by an older screen: kept as it is. */
    prepMinutes: z.number().int().min(1).max(MAX_PREP_MINUTES).nullable().optional(),
    imageUrl: pictureUrl,
    modifiers: z.array(modifierGroupSchema).max(10).default([]),
    available: z.boolean().default(true),
    /** The guest menu's other languages. Left out by an older screen: the product keeps its own. */
    translations: translationsSchema.optional(),
    /** A set menu's courses (model/set-menus); null for an ordinary product. Left out by an older screen: kept as it is. */
    setMenu: setMenuSchema.nullable().optional(),
    /** "Price set at sale": the till asks the amount each time. Left out by an older screen or the API: kept as it is. */
    openPrice: z.boolean().optional(),
    /** Buffet libre (model/buffet); null for any other product. Left out by an older screen: kept as it is. */
    buffet: buffetSchema.nullable().optional(),
    /** Prices by day and hour (model/menu-days). Left out by an older screen: kept as they are. */
    dayPrices: dayPricesSchema.optional(),
    /** The combo "Make it a meal" opens; null: none. Left out by an older screen: kept as it is. */
    upsellId: id.nullable().optional(),
    /** Shared option groups it uses, from the venue's library. Left out by an older screen: kept as they are. */
    modifierSets: z
        .array(id)
        .max(10)
        .refine((ids) => new Set(ids).size === ids.length)
        .optional()
});
export type ProductInput = z.infer<typeof productInput>;

/** A product copied as a new one under the name given (the screen's "Name (copy)"). */
export const duplicateProductInput = z.object({ id, name: name(120) });

/** The categories in the order the menu and the order screen show them: every id once. */
export const categoryOrderInput = z.object({
    ids: z
        .array(id)
        .min(1)
        .max(500)
        .refine((ids) => new Set(ids).size === ids.length)
});

/**
 * A category's products in the order given. `handOrdered` keeps that order on
 * the order screen; false puts the best sellers first there again.
 */
export const productOrderInput = z.object({
    categoryId: id,
    ids: z
        .array(id)
        .max(5000)
        .refine((ids) => new Set(ids).size === ids.length),
    handOrdered: z.boolean()
});

export const availabilityInput = z.object({
    productId: id,
    venueId: id.nullable(),
    available: z.boolean()
});

export const bulkPriceInput = z.object({
    /** Null: every category. */
    categoryId: id.nullable(),
    kind: z.enum(["percent", "amount"]),
    /** Basis points for percent (-5000..10000), cents for amount. */
    value: z.number().int().min(-100_000).max(100_000),
    roundTo: z.number().int().min(1).max(100).default(1)
});
export type BulkPriceInput = z.infer<typeof bulkPriceInput>;

export const importInput = z.object({
    csv: z.string().min(1).max(5_000_000),
    replacePrices: z.boolean().default(true)
});

export const idInput = z.object({ id });

/** A category, and with `withProducts` the products still in it, deleted together. */
export const categoryDeleteInput = z.object({ id, withProducts: z.boolean().default(false) });

/** Duplicates the person has seen and chose to keep: the server refuses an unseen one. */
export const productSaveInput = productInput.extend({
    confirmDuplicate: z.boolean().default(false)
});

/** A bulk price change exactly as previewed: each product with the price the person saw. */
export const bulkPriceApplyInput = z
    .object({
        kind: z.enum(BULK_KINDS),
        /** Basis points for percent, cents for amount, the new price in cents for set (which may be 0: free). */
        value: z.number().int().min(-100_000).max(100_000),
        rule: z.enum(ROUNDING_RULES),
        seen: z
            .array(z.object({ id, price: cents }))
            .min(1)
            .max(5000)
    })
    .refine((change) => (change.kind === "set" ? change.value >= 0 : change.value !== 0));
export type BulkPriceApplyInput = z.infer<typeof bulkPriceApplyInput>;

export const undoChangeInput = z.object({ changeId: id });

const importRow = z.object({
    row: z.number().int().min(1).max(1_000_000),
    category: name(80),
    name: name(120),
    price: cents,
    taxRateBp: z.number().int().min(0).max(10_000),
    allergens: z.array(z.enum(ALLERGEN_KEYS)).max(14),
    sku: z
        .string()
        .trim()
        .max(64)
        .nullable()
        .transform((v) => v || null),
    description: z.string().trim().max(500),
    available: z.boolean(),
    station: z
        .string()
        .trim()
        .max(40)
        .nullable()
        .transform((v) => v || null),
    imageUrl: z
        .string()
        .trim()
        .max(500)
        .nullable()
        .transform((v) => v || null)
        .refine((v) => v === null || /^(https?:\/\/|\/)/i.test(v)),
    options: z
        .array(
            z.object({
                group: name(60),
                name: name(60),
                price: z.number().int().min(0).max(100_000),
                pick: z.literal("one").optional()
            })
        )
        .max(400),
    /** Languages read from `name_fr`-style columns; only those the file has are written. */
    translations: translationsSchema.optional()
});

const reviewChoice = z.discriminatedUnion("action", [
    z.object({ action: z.literal("merge"), productId: id }),
    z.object({ action: z.literal("keep") }),
    z.object({ action: z.literal("skip") })
]);

export const importApplyInput = z.object({
    source: z.enum(IMPORT_SOURCES),
    rows: z.array(importRow).min(1).max(5000),
    /** Keyed by file row number. */
    choices: z
        .array(z.object({ row: z.number().int().min(1), choice: reviewChoice }))
        .max(5000)
        .default([]),
    /** The column match used, kept for the next file with the same headers. */
    mapping: z
        .object({
            key: z.string().trim().min(1).max(80),
            columns: z.record(z.enum(IMPORT_FIELDS), z.number().int().min(0).max(500).nullable())
        })
        .nullable()
        .default(null)
});
export type ImportApplyInput = z.infer<typeof importApplyInput>;

export const mappingQuery = z.object({ key: z.string().trim().min(1).max(80) });

export const menuVenueInput = z.object({ venueId: id });
export const menuSwitchInput = z.object({ venueId: id, enabled: z.boolean() });

/** A shared option group set ("Burger extras", "Sauces"): products pick it instead of copying its options. */
export const modifierSetInput = z.object({
    id: id.nullable(),
    name: name(60),
    groups: z.array(modifierGroupSchema).min(1).max(10)
});
export type ModifierSetInput = z.infer<typeof modifierSetInput>;

/** An option sold out ("86") at a venue, or back. */
export const optionSoldOutInput = z.object({
    venueId: id,
    optionId: z.string().min(1).max(40),
    soldOut: z.boolean()
});

/**
 * The same change to several products picked on the menu: a category to move
 * them to, sold out or back on at a venue, a tax class, selling hours, the
 * station or printer their lines go to. At
 * least one is given; what is left out is not touched.
 */
export const bulkEditInput = z
    .object({
        ids: z.array(id).min(1).max(1000),
        categoryId: id.optional(),
        /** Sold out (false) or back on (true) at `venueId`, as the menu's own button does. */
        available: z.boolean().optional(),
        venueId: id.nullable().optional(),
        taxClass: z.enum(TAX_CLASSES).nullable().optional(),
        schedule: scheduleSchema.nullable().optional(),
        /** Where their lines print (a route or station key); null: each follows its category's. */
        station: z
            .string()
            .trim()
            .max(40)
            .nullable()
            .optional()
            .transform((v) => (v === "" ? null : v)),
        /** Shared option group sets added to each product (after the ones it already uses) or taken off it. */
        attachSets: z.array(id).max(10).optional(),
        detachSets: z.array(id).max(10).optional()
    })
    .refine(
        (edit) =>
            edit.categoryId !== undefined ||
            edit.available !== undefined ||
            edit.taxClass !== undefined ||
            edit.schedule !== undefined ||
            edit.station !== undefined ||
            (edit.attachSets?.length ?? 0) > 0 ||
            (edit.detachSets?.length ?? 0) > 0
    )
    .refine((edit) => !(edit.attachSets ?? []).some((s) => (edit.detachSets ?? []).includes(s)))
    .refine((edit) => edit.available === undefined || typeof edit.venueId === "string");
export type BulkEditInput = z.infer<typeof bulkEditInput>;
