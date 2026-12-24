/**
 * What another point of sale hands over when a venue moves to Polaris, as one
 * versioned file: its taxes, families, products and prices, option groups, set
 * menus, rooms and tables, prep stations and printers, staff with their PINs,
 * customers, payment methods and the daily sales totals it kept.
 *
 * The adapters (model/pos-import/adapters) build it from Maitre, Numier or any
 * spreadsheet; the developer API and the MCP tools take it as it is. Every
 * entity carries the code it had in the old program, and that code - with the
 * source and the venue - is what makes a second import of the same file add
 * nothing (lib/pos-import).
 *
 * The menu part becomes a model/menu-bundle file, so the menu is imported by
 * the same preview, duplicate rule and Undo as a menu copied between venues.
 *
 * Pure.
 */

import { z } from "zod";
import { STATION_KINDS } from "../stations";
import { SET_KINDS } from "../set-menus";
import { ALLERGEN_KEYS } from "../allergens";
import { PIN_ROLES } from "../discount-limits";
import { TABLE_SHAPES, managerPin } from "../order-schemas";
import { MENU_BUNDLE_FORMAT, MENU_BUNDLE_VERSION, MENU_BUNDLE_MAX_PRODUCTS, menuBundleSchema, type MenuBundle } from "../menu-bundle";

export const POS_IMPORT_FORMAT = "polaris-hospitality-import";
export const POS_IMPORT_VERSION = 1;
export const POS_SOURCES = ["maitre", "numier", "generic"] as const;
export type PosSource = (typeof POS_SOURCES)[number];

/** The most rows one file holds per section; a bigger menu is sent in chunks under one import. */
export const POS_IMPORT_LIMITS = {
    taxes: 20,
    categories: 500,
    modifierSets: 200,
    products: MENU_BUNDLE_MAX_PRODUCTS,
    rooms: 50,
    tables: 2000,
    stations: 30,
    staff: 500,
    customers: 20_000,
    tenders: 20,
    salesTotals: 3660
} as const;

const code = z.string().trim().min(1).max(64);
const label = (max: number) => z.string().trim().min(1).max(max);
const text = (max: number) => z.string().trim().max(max).default("");
const cents = z.number().int().min(0).max(100_000_000);
const rateBp = z.number().int().min(0).max(10_000);

/** Codes must be unique within a section: the second row of the same code would never be imported. */
const uniqueCodes = <T extends { code: string }>(rows: readonly T[]) => new Set(rows.map((r) => r.code)).size === rows.length;

export const posTaxSchema = z.object({ code, name: text(60), rateBp });

export const posCategorySchema = z.object({ code, name: label(80) });

export const posModifierSetSchema = z.object({
    code,
    name: label(80),
    groups: z
        .array(
            z
                .object({
                    name: label(60),
                    min: z.number().int().min(0).max(20).default(0),
                    max: z.number().int().min(1).max(20).default(1),
                    options: z.array(z.object({ name: label(60), price: z.number().int().min(-100_000).max(100_000).default(0) })).min(1).max(40)
                })
                .refine((g) => g.min <= g.max, { path: ["min"] })
        )
        .min(1)
        .max(20)
});

export const posSetMenuSchema = z.object({
    kind: z.enum(SET_KINDS).optional(),
    courses: z
        .array(
            z.object({
                name: label(60),
                course: z.number().int().min(0).max(9).default(1),
                picks: z.number().int().min(1).max(5).default(1),
                required: z.boolean().default(true),
                /** Product codes of the dishes to choose from. */
                dishes: z.array(code).min(1).max(60)
            })
        )
        .min(1)
        .max(8)
});

export const posProductSchema = z.object({
    code,
    category: code,
    name: label(120),
    price: cents,
    /** The tax's code in `taxes`; null with `taxRateBp`, or the venue's default rate. */
    tax: code.nullable().default(null),
    taxRateBp: rateBp.optional(),
    sku: z.string().trim().max(64).nullable().default(null).transform((v) => v || null),
    /** The code of a station in `stations`. */
    station: code.nullable().default(null),
    description: text(500),
    allergens: z.array(z.enum(ALLERGEN_KEYS)).max(14).default([]),
    available: z.boolean().default(true),
    modifierSets: z.array(code).max(10).default([]),
    setMenu: posSetMenuSchema.nullable().default(null)
});

export const posRoomSchema = z.object({
    code,
    name: label(60),
    tables: z
        .array(z.object({ code, name: label(40), seats: z.number().int().min(1).max(50).default(4), shape: z.enum(TABLE_SHAPES).default("square") }))
        .max(500)
        .default([])
        .refine(uniqueCodes, { message: "duplicate" })
});

export const posStationSchema = z.object({
    code,
    name: label(40),
    kind: z.enum(STATION_KINDS).default("kitchen"),
    /** The printer's name in the old program: printers are paired at the bar, never created from a file. */
    printer: z.string().trim().max(80).nullable().default(null).transform((v) => v || null)
});

export const posStaffSchema = z.object({
    code,
    name: label(60),
    role: z.enum(PIN_ROLES).default("waiter"),
    /** Hashed on import and never stored, logged or shown back. A weak or taken one is left out and reported. */
    pin: managerPin.nullable().default(null)
});

export const posCustomerSchema = z.object({
    code,
    name: text(120),
    phone: text(40),
    email: z.string().trim().toLowerCase().max(200).default(""),
    note: text(500),
    marketingConsent: z.boolean().default(false)
});

export const posTenderSchema = z.object({
    code,
    name: label(40),
    inDrawer: z.boolean().default(false),
    change: z.boolean().default(false)
});

export const posSalesTotalSchema = z.object({
    day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    gross: z.number().int().min(0).max(10_000_000_000),
    tickets: z.number().int().min(0).max(1_000_000).default(0)
});

export const posImportSchema = z
    .object({
        format: z.literal(POS_IMPORT_FORMAT),
        version: z.literal(POS_IMPORT_VERSION),
        source: z.enum(POS_SOURCES),
        currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/),
        /** The venue it came from, as a label only. */
        venue: z.string().trim().max(80).default(""),
        taxes: z.array(posTaxSchema).max(POS_IMPORT_LIMITS.taxes).default([]),
        categories: z.array(posCategorySchema).max(POS_IMPORT_LIMITS.categories).default([]),
        modifierSets: z.array(posModifierSetSchema).max(POS_IMPORT_LIMITS.modifierSets).default([]),
        products: z.array(posProductSchema).max(POS_IMPORT_LIMITS.products).default([]),
        rooms: z.array(posRoomSchema).max(POS_IMPORT_LIMITS.rooms).default([]),
        stations: z.array(posStationSchema).max(POS_IMPORT_LIMITS.stations).default([]),
        staff: z.array(posStaffSchema).max(POS_IMPORT_LIMITS.staff).default([]),
        customers: z.array(posCustomerSchema).max(POS_IMPORT_LIMITS.customers).default([]),
        tenders: z.array(posTenderSchema).max(POS_IMPORT_LIMITS.tenders).default([]),
        /** Kept for the report only: the old program's tickets are not replayed as Polaris orders. */
        salesTotals: z.array(posSalesTotalSchema).max(POS_IMPORT_LIMITS.salesTotals).default([])
    })
    .refine((b) => uniqueCodes(b.taxes), { path: ["taxes"], message: "duplicate" })
    .refine((b) => uniqueCodes(b.categories), { path: ["categories"], message: "duplicate" })
    .refine((b) => uniqueCodes(b.modifierSets), { path: ["modifierSets"], message: "duplicate" })
    .refine((b) => uniqueCodes(b.products), { path: ["products"], message: "duplicate" })
    .refine((b) => uniqueCodes(b.rooms), { path: ["rooms"], message: "duplicate" })
    .refine((b) => uniqueCodes(b.stations), { path: ["stations"], message: "duplicate" })
    .refine((b) => uniqueCodes(b.staff), { path: ["staff"], message: "duplicate" })
    .refine((b) => uniqueCodes(b.customers), { path: ["customers"], message: "duplicate" })
    .refine((b) => uniqueCodes(b.tenders), { path: ["tenders"], message: "duplicate" })
    .refine((b) => b.rooms.reduce((n, r) => n + r.tables.length, 0) <= POS_IMPORT_LIMITS.tables, { path: ["rooms"], message: "tables" });

export type PosImport = z.infer<typeof posImportSchema>;
export type PosProduct = PosImport["products"][number];

/**
 * What the person decided for what the file could not say: a tax code mapped to
 * a rate, a station or printer code mapped to one of the venue's stations (by
 * its key; "" sends it to the default route).
 */
export const posMappingsSchema = z.object({
    taxes: z.record(code, rateBp).default({}).refine((m) => Object.keys(m).length <= 50),
    stations: z.record(code, z.string().trim().max(40)).default({}).refine((m) => Object.keys(m).length <= 50)
});
export type PosMappings = z.infer<typeof posMappingsSchema>;

/** Reads a file's text as an import bundle, or null when it is not one. */
export function readPosImport(text: string): PosImport | null {
    try {
        const parsed = posImportSchema.safeParse(JSON.parse(text));
        return parsed.success ? parsed.data : null;
    } catch {
        return null;
    }
}

/** An empty bundle to fill. */
export function emptyPosImport(source: PosSource, currency: string, venue = ""): PosImport {
    return posImportSchema.parse({ format: POS_IMPORT_FORMAT, version: POS_IMPORT_VERSION, source, currency, venue });
}

export type PosEntity = "category" | "modifierSet" | "product" | "room" | "table" | "station" | "staff" | "customer" | "tender";

/** The id an entity of the file is given: the same code, source and venue always give the same one. */
export type KeyOf = (entity: PosEntity, code: string) => string;

/** A product's tax rate: its own, the mapped one, its tax's, or the default; null when its tax code is unknown and unmapped. */
export function productRate(product: PosProduct, taxes: ReadonlyMap<string, number>, mappings: PosMappings, fallbackBp: number): number | null {
    if (product.taxRateBp !== undefined) return product.taxRateBp;
    if (product.tax === null) return fallbackBp;
    return mappings.taxes[product.tax] ?? taxes.get(product.tax) ?? null;
}

/** A product's station key in the venue, or null for the category's route. */
export function productStation(product: PosProduct, stationKeys: ReadonlyMap<string, string>, mappings: PosMappings): string | null {
    if (product.station === null) return null;
    const mapped = mappings.stations[product.station];
    if (mapped !== undefined) return mapped || null;
    return stationKeys.get(product.station) ?? null;
}

/**
 * The menu part of the file as a menu bundle, keyed by `keyOf`, so a set
 * menu's dishes and a product's option groups point at the right items once
 * imported. A product whose tax cannot be resolved takes `fallbackBp`, and one
 * whose family is not in the file is left out; the preview reports both.
 */
export function toMenuBundle(
    bundle: PosImport,
    keyOf: KeyOf,
    opts: { readonly mappings: PosMappings; readonly fallbackBp: number; readonly stationKeys: ReadonlyMap<string, string> }
): MenuBundle {
    const taxes = new Map(bundle.taxes.map((t) => [t.code, t.rateBp]));
    const categoryCodes = new Set(bundle.categories.map((c) => c.code));
    const products = bundle.products.filter((p) => categoryCodes.has(p.category));
    const productCodes = new Set(products.map((p) => p.code));
    const setCodes = new Set(bundle.modifierSets.map((s) => s.code));
    return menuBundleSchema.parse({
        format: MENU_BUNDLE_FORMAT,
        version: MENU_BUNDLE_VERSION,
        currency: bundle.currency,
        venue: bundle.venue,
        categories: bundle.categories.map((c) => ({ key: keyOf("category", c.code), name: c.name })),
        modifierSets: bundle.modifierSets.map((s) => ({
            key: keyOf("modifierSet", s.code),
            name: s.name,
            groups: s.groups.map((g, gi) => ({
                id: `g${gi + 1}`,
                name: g.name,
                min: g.min,
                max: g.max,
                options: g.options.map((o, oi) => ({ id: `g${gi + 1}o${oi + 1}`, name: o.name, price: o.price }))
            }))
        })),
        products: products.map((p) => ({
            key: keyOf("product", p.code),
            category: keyOf("category", p.category),
            name: p.name,
            description: p.description,
            price: p.price,
            taxRateBp: productRate(p, taxes, opts.mappings, opts.fallbackBp) ?? opts.fallbackBp,
            allergens: p.allergens,
            sku: p.sku,
            station: productStation(p, opts.stationKeys, opts.mappings),
            available: p.available,
            modifierSets: p.modifierSets.filter((s) => setCodes.has(s)).map((s) => keyOf("modifierSet", s)),
            setMenu: p.setMenu ? toSetMenu(p.setMenu, productCodes, keyOf) : null
        }))
    });
}

/** A set menu whose dishes point at the imported products; a course with none of its dishes in the file is dropped, and a menu left with no course is none. */
function toSetMenu(menu: NonNullable<PosProduct["setMenu"]>, productCodes: ReadonlySet<string>, keyOf: KeyOf) {
    const courses = menu.courses.flatMap((c) => {
        const dishes = [...new Set(c.dishes.filter((d) => productCodes.has(d)))];
        if (!dishes.length) return [];
        return [{
            name: c.name,
            course: c.course,
            picks: Math.min(c.picks, dishes.length),
            required: c.required,
            options: dishes.map((d) => ({ productId: keyOf("product", d), supplement: 0 }))
        }];
    });
    if (!courses.length) return null;
    return { ...(menu.kind ? { kind: menu.kind } : {}), courses: courses.map((c, i) => ({ id: `c${i + 1}`, ...c })) };
}
