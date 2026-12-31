/**
 * Menus from other point-of-sale programs. A spreadsheet export is read in
 * three steps: its columns are matched to the fields of a product (guessed from
 * the header names in English or Spanish, which the person can change), every
 * row is read with that match, and the rows are compared with the menu so the
 * person sees what will be added, updated, left alone or looks like a duplicate
 * before anything is written.
 *
 * A program gets a preset only where its export format is published; the
 * source of each is named next to it. Programs with no published format
 * (Numier, Revo, Agora, Glop) are read through the same column match, which
 * reads any spreadsheet: their exports are guessed from the Spanish names a
 * till uses (familia, articulo, PVP, IVA, codigo...).
 *
 * Pure.
 */

import type { Allergen } from "./allergens";
import { fold, parseAllergens, parsePrice, parseTax } from "./catalog-csv";
import { findDuplicates, normalizeCode, normalizeName, sameProduct, type Comparable, type Duplicate } from "./duplicates";
import { mergeTranslations, sameTranslations, translationColumn, translationsOf, type MenuTranslations } from "./menu-translations";

export const IMPORT_FIELDS = [
    "category",
    "name",
    "variant",
    "price",
    "tax",
    "allergens",
    "sku",
    "barcode",
    "plu",
    "description",
    "available",
    "station",
    "image",
    "optionGroup",
    "option",
    "optionPrice",
    "type"
] as const;
export type ImportField = (typeof IMPORT_FIELDS)[number];

/** The column each field is read from, by its index in the header row; null is not read. */
export type ColumnMapping = Partial<Record<ImportField, number | null>>;

export const IMPORT_SOURCES = ["auto", "numier", "revo", "agora", "glop", "square", "toast", "lightspeed", "loyverse", "odoo", "generic"] as const;
export type ImportSource = (typeof IMPORT_SOURCES)[number];

/** A program with a published export format, or the general column match. */
type Preset = "square" | "toast" | "lightspeed" | "loyverse" | "odoo" | "generic";

/** Programs without a published export format are read with the general match. */
export function presetOf(source: ImportSource): Preset {
    return source === "square" || source === "toast" || source === "lightspeed" || source === "loyverse" || source === "odoo" ? source : "generic";
}

/** Header names as folded by `key`, per field. Generic names apply to every source. */
const GENERIC: Record<ImportField, readonly string[]> = {
    category: ["category", "categoria", "familia", "family", "grupo", "group", "seccion", "departamento", "department", "subfamilia"],
    name: ["name", "nombre", "producto", "product", "articulo", "article", "item", "descripcion corta", "item name"],
    variant: ["variant", "variante", "variation", "variacion", "formato", "tamano", "size"],
    price: ["price", "precio", "pvp", "precio venta", "precio de venta", "pvp con iva", "precio con iva", "sale price", "importe", "tarifa"],
    tax: ["tax", "iva", "impuesto", "tipo iva", "% iva", "iva %", "vat", "tax rate"],
    allergens: ["allergens", "alergenos", "allergen"],
    sku: ["sku", "codigo", "code", "referencia", "reference", "ref", "cod", "codigo articulo", "internal reference"],
    barcode: ["barcode", "codigo de barras", "codigo barras", "ean", "ean13", "gtin", "upc"],
    plu: ["plu"],
    description: ["description", "descripcion", "detalle", "descripcion larga"],
    available: ["available", "disponible", "activo", "active", "enabled", "visible", "en venta"],
    station: ["station", "estacion", "impresora", "printer", "zona", "destino"],
    image: ["image", "imagen", "foto", "picture", "image url", "url imagen"],
    optionGroup: ["modifier group", "grupo de modificadores", "grupo modificador", "option group", "grupo de opciones", "modificador grupo"],
    option: ["modifier", "modificador", "option", "opcion", "extra"],
    optionPrice: ["modifier price", "precio modificador", "option price", "precio opcion", "extra price", "suplemento"],
    type: []
};

/**
 * Header names each published format uses. Sources:
 * - Square: https://squareup.com/help/ca/en/article/8211-item-import-spreadsheet-glossary
 *   (Token, Item Name, Variation Name, SKU, Description, Categories, Price, "Tax - Name (7%)", Enabled [Location])
 * - Toast: https://support.toasttab.com/en/article/Toast-for-Restaurant-Retail-Build-Your-Import-Template
 *   (name, pos name, description, category group, category, price, barcode, plu, image URL; no tax column)
 * - Lightspeed Restaurant K-Series: https://k-series-support.lightspeedhq.com/hc/articles/1260804656109
 *   (SKU, Name, Type, Accounting group, Default price, Extra price, Statistic group, Menu/Screen, Barcode, Min - Max)
 * - Loyverse: https://help.loyverse.com/help/importing-and-exporting
 *   (Handle, SKU, Name, Category, Description, Price, Default price, Available for sale, Option 1 value,
 *   Barcode, "Modifier - Name" Y/N, "Tax - Name" Y/N; decimal point)
 * - Odoo: https://www.odoo.com/documentation/18.0/applications/essentials/export_import_data.html
 *   (an export names its columns by field label; the product fields are Name, Sales Price, Internal
 *   Reference, Barcode, Product Category / Point of Sale Category, Customer Taxes)
 */
const PRESETS: Record<Preset, Partial<Record<ImportField, readonly string[]>>> = {
    square: {
        name: ["item name"],
        variant: ["variation name"],
        category: ["categories", "category", "reporting category"],
        price: ["price"],
        sku: ["sku"],
        barcode: ["gtin"],
        description: ["description"]
    },
    toast: {
        name: ["name"],
        category: ["category", "category group", "subcategory"],
        price: ["price"],
        barcode: ["barcode"],
        plu: ["plu"],
        description: ["description"],
        image: ["image url"]
    },
    lightspeed: {
        name: ["name"],
        sku: ["sku"],
        type: ["type"],
        price: ["default price"],
        category: ["statistic group", "menu/screen", "accounting group"],
        barcode: ["barcode"]
    },
    loyverse: {
        name: ["name"],
        sku: ["sku"],
        category: ["category"],
        price: ["price", "default price"],
        variant: ["option 1 value"],
        available: ["available for sale"],
        barcode: ["barcode"],
        description: ["description"]
    },
    odoo: {
        name: ["name", "nombre", "product name"],
        price: ["sales price", "precio de venta", "list price"],
        sku: ["internal reference", "referencia interna"],
        barcode: ["barcode", "codigo de barras"],
        category: ["point of sale category", "pos product category", "categoria del pdv", "product category", "categoria de producto"],
        tax: ["customer taxes", "impuestos del cliente", "impuestos de cliente"],
        description: ["sales description", "descripcion de venta"]
    },
    generic: {}
};

/** A header as compared: folded, punctuation kept only where formats use it ("menu/screen", "% iva"). */
export function headerKey(header: string): string {
    return fold(header)
        .replace(/[_.:*]+/g, " ")
        .replace(/\s+/g, " ")
        .trim();
}

/** Which published format a header row comes from, or generic. */
export function detectSource(headers: readonly string[]): Preset {
    const keys = new Set(headers.map(headerKey));
    const has = (...names: string[]) => names.every((n) => keys.has(n));
    if (has("token", "item name", "variation name")) return "square";
    if (has("handle", "sku", "name") || [...keys].some((k) => k.startsWith("available for sale"))) return "loyverse";
    if (has("accounting group") || (has("sku", "type") && has("default price"))) return "lightspeed";
    if (has("category group") || has("pos name")) return "toast";
    if (has("sales price") || has("precio de venta") || has("internal reference") || has("referencia interna")) return "odoo";
    return "generic";
}

/** A first guess at the column of every field: the source's own names first, then the general ones. */
export function guessMapping(headers: readonly string[], source: ImportSource): ColumnMapping {
    const preset = source === "auto" ? detectSource(headers) : presetOf(source);
    const keys = headers.map(headerKey);
    const taken = new Set<number>();
    const mapping: ColumnMapping = {};
    for (const names of [PRESETS[preset], GENERIC]) {
        for (const field of IMPORT_FIELDS) {
            if (mapping[field] !== undefined && mapping[field] !== null) continue;
            for (const name of names[field] ?? []) {
                const index = keys.findIndex((k, i) => k === name && !taken.has(i));
                if (index >= 0) {
                    mapping[field] = index;
                    taken.add(index);
                    break;
                }
            }
        }
    }
    for (const field of IMPORT_FIELDS) if (mapping[field] === undefined) mapping[field] = null;
    return mapping;
}

/** Same headers, same key: a mapping someone adjusted is offered again for the next file like it. */
export function mappingKey(source: ImportSource, headers: readonly string[]): string {
    let hash = 0x811c9dc5;
    for (const ch of headers.map(headerKey).join("|")) {
        hash ^= ch.codePointAt(0) ?? 0;
        hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return `${source}:${hash.toString(16).padStart(8, "0")}`;
}

export interface ImportOption {
    readonly group: string;
    readonly name: string;
    readonly price: number;
    /** "one": a size or variant, so the group is required and takes exactly one option. */
    readonly pick?: "one";
}

/** One product as read from the file, before it is compared with the menu. */
export interface ImportRow {
    /** 1-based row of the file (the header is row 1); the first row of a product read from several. */
    readonly row: number;
    readonly category: string;
    readonly name: string;
    readonly price: number;
    readonly taxRateBp: number;
    readonly allergens: Allergen[];
    readonly sku: string | null;
    readonly description: string;
    readonly available: boolean;
    readonly station: string | null;
    readonly imageUrl: string | null;
    readonly options: ImportOption[];
    /** From `name_fr`/`description_fr` columns: only the languages the file has. */
    readonly translations?: MenuTranslations;
}

export type SkipReason = "name" | "category" | "price" | "type" | "repeated" | "review" | "gone";

export interface ImportRead {
    readonly rows: ImportRow[];
    readonly skipped: Array<{ row: number; reason: SkipReason }>;
    /** Columns the format has that the menu does not keep (modifier sets by name, stock...), for the report. */
    readonly ignored: string[];
    /** True when a tax came from no column and the 10 % default was used. */
    readonly defaultTax: boolean;
}

const NO = new Set(["no", "n", "false", "0", "falso", "inactivo", "inactive"]);
const YES = new Set(["y", "yes", "si", "true", "1", "x"]);
const PLAIN_VARIANT = new Set(["", "regular", "normal", "unica", "default", "standard", "estandar"]);

/** "Tax - IVA (10%)", "Tax - IVA 10" -> 1000; a column with no rate in its name -> null. */
function rateInHeader(header: string): number | null {
    const match = /(\d+(?:[.,]\d+)?)\s*%?\s*\)?\s*$/.exec(header.replace(/\)\s*$/, ""));
    if (!match?.[1]) return null;
    return parseTax(match[1]);
}

/** A tax cell: "10", "10%", or text with a rate in it ("IVA 10% (Bienes)"). */
function cellTax(raw: string): number | null {
    const direct = parseTax(raw);
    if (direct !== null) return direct;
    const match = /(\d+(?:[.,]\d+)?)\s*%/.exec(raw);
    return match?.[1] ? parseTax(match[1]) : null;
}

/** A category cell: Square writes several separated by commas and a path with ">". The first, its last step. */
function cellCategory(raw: string, preset: Preset): string {
    const first = raw.split(/(?<!\\),/)[0] ?? "";
    let step = first.split(/(?<!\\)>/).pop() ?? "";
    // Lightspeed statistic groups are "category/tag" and screens "Menu/Screen";
    // Odoo writes a category with its parents, "All / Drinks".
    if (preset === "lightspeed") step = step.split("/")[0] ?? "";
    if (preset === "odoo") step = step.split("/").pop() ?? "";
    return step.replace(/\\([,>])/g, "$1").trim();
}

/** Every row of the file read with `mapping`. `rows[0]` is the header row. */
export function readImportRows(rows: readonly string[][], mapping: ColumnMapping, source: ImportSource): ImportRead {
    const headers = rows[0] ?? [];
    const preset = source === "auto" ? detectSource(headers) : presetOf(source);
    const keys = headers.map(headerKey);
    const mapped = new Set(Object.values(mapping).filter((v): v is number => typeof v === "number"));
    // Tax as Y/N columns, one per tax (Square: "Tax - Sales (7%)", Loyverse: "Tax - Name").
    const taxColumns = keys.flatMap((k, i) => (/^tax\s*[-–]/.test(k) && !mapped.has(i) ? [{ i, rate: rateInHeader(headers[i] ?? "") }] : []));
    // The guest menu's languages, read by their header ("name_fr", "descripcion_de") rather than matched.
    const languageColumns = keys.flatMap((k, i) => {
        const column = mapped.has(i) ? null : translationColumn(k);
        return column ? [{ i, ...column }] : [];
    });
    const ignored = headers.filter((h, i) => !mapped.has(i) && !taxColumns.some((t) => t.i === i) && !languageColumns.some((c) => c.i === i) && h.trim() !== "");
    const at = (row: readonly string[], field: ImportField) => {
        const index = mapping[field];
        return typeof index === "number" ? (row[index] ?? "").trim() : "";
    };
    const out: Array<ImportRow & { options: ImportOption[] }> = [];
    const byKey = new Map<string, number>();
    const skipped: ImportRead["skipped"] = [];
    let defaultTax = false;
    rows.slice(1).forEach((row, i) => {
        const number = i + 2;
        const type = fold(at(row, "type"));
        // Lightspeed rows of type Sub-item, Group or Combo are not products of their own.
        if (preset === "lightspeed" && type !== "" && type !== "item") return void skipped.push({ row: number, reason: "type" });
        const base = at(row, "name");
        const variant = at(row, "variant");
        const name = base && !PLAIN_VARIANT.has(fold(variant)) ? `${base} ${variant}` : base;
        if (!name) return void skipped.push({ row: number, reason: "name" });
        const category = cellCategory(at(row, "category"), preset);
        if (!category) return void skipped.push({ row: number, reason: "category" });
        const group = at(row, "optionGroup");
        const optionName = at(row, "option");
        // An extra price that cannot be read leaves the option out and says so: never added for free.
        const extra = at(row, "optionPrice");
        const optionPrice = extra ? parsePrice(extra) : 0;
        if (optionName && optionPrice === null) skipped.push({ row: number, reason: "price" });
        const option = optionName && optionPrice !== null ? { group: group || optionName, name: optionName, price: optionPrice } : null;
        const key = `${normalizeName(category)}\u0000${normalizeName(name)}`;
        const earlier = byKey.get(key);
        if (earlier !== undefined) {
            // A product written over several rows, one modifier option per row.
            if (option) out[earlier]!.options.push(option);
            else if (!optionName) skipped.push({ row: number, reason: "repeated" });
            return;
        }
        const price = parsePrice(at(row, "price"));
        let taxRateBp: number | null;
        const taxCell = at(row, "tax");
        if (taxCell) taxRateBp = cellTax(taxCell);
        else {
            const on = taxColumns.find((t) => YES.has(fold(row[t.i] ?? "")));
            taxRateBp = on?.rate ?? 1000;
            if (!on || on.rate === null) defaultTax = true;
        }
        if (price === null || taxRateBp === null) return void skipped.push({ row: number, reason: "price" });
        const image = at(row, "image");
        const code = at(row, "sku") || at(row, "barcode") || at(row, "plu");
        byKey.set(key, out.length);
        out.push({
            row: number,
            category: category.slice(0, 80),
            name: name.slice(0, 120),
            price,
            taxRateBp,
            allergens: parseAllergens(at(row, "allergens")),
            sku: code.slice(0, 64) || null,
            description: at(row, "description").replace(/<[^>]*>/g, "").slice(0, 500),
            available: !NO.has(fold(at(row, "available"))),
            station: at(row, "station").slice(0, 40) || null,
            imageUrl: /^https?:\/\//i.test(image) || image.startsWith("/") ? image.slice(0, 500) : null,
            options: option ? [option] : [],
            ...translationsOf(row, languageColumns)
        });
    });
    return { rows: out, skipped, ignored, defaultTax };
}

/** The menu as the comparison needs it. */
export interface MenuProduct extends Comparable {
    readonly price: number;
    readonly taxRateBp: number;
    readonly allergens: readonly string[];
    readonly description: string;
    readonly available: boolean;
    readonly station: string | null;
    readonly imageUrl: string | null;
    readonly modifiers: ReadonlyArray<{ name: string; options: ReadonlyArray<{ name: string; price: number }> }>;
    readonly translations?: MenuTranslations;
}

export interface MenuCategory {
    readonly id: string;
    readonly name: string;
}

/**
 * - create: nothing like it on the menu
 * - update: the same product (same code, or same name in its category), with something different
 * - unchanged: the same product, already exactly like this: importing a file twice lands here
 * - review: looks like a product already there; nothing is written until the person decides
 */
export type PlanStatus = "create" | "update" | "unchanged" | "review";

export interface PlannedRow<P extends MenuProduct = MenuProduct> {
    readonly row: ImportRow;
    readonly status: PlanStatus;
    /** The product it updates, for update and unchanged. */
    readonly target: P | null;
    /** Likely duplicates, for review. */
    readonly duplicates: Duplicate<P>[];
}

/** The category id a row lands in: an existing one by name, or a stand-in for one the import makes. */
export function categoryKey(name: string, categories: readonly MenuCategory[]): string {
    const folded = normalizeName(name);
    return categories.find((c) => normalizeName(c.name) === folded)?.id ?? `new:${folded}`;
}

/** Modifier groups from the options a file listed, in the shape the menu stores. */
export function groupsOf(options: readonly ImportOption[]) {
    const groups = new Map<string, Array<{ name: string; price: number }>>();
    const pickOne = new Set<string>();
    for (const o of options) {
        const list = groups.get(o.group) ?? [];
        if (!list.some((x) => normalizeName(x.name) === normalizeName(o.name))) list.push({ name: o.name, price: o.price });
        groups.set(o.group, list);
        if (o.pick === "one") pickOne.add(o.group);
    }
    return [...groups.entries()].slice(0, 10).map(([name, list], g) => ({
        id: `import-${g + 1}`,
        name: name.slice(0, 60),
        min: pickOne.has(name) ? 1 : 0,
        max: pickOne.has(name) ? 1 : Math.min(20, list.length),
        options: list.slice(0, 40).map((o, i) => ({ id: `import-${g + 1}-${i + 1}`, name: o.name.slice(0, 60), price: o.price }))
    }));
}

/** Whether writing `row` over `product` would change anything. */
export function differs(row: ImportRow, product: MenuProduct, categoryId: string): boolean {
    const sameModifiers =
        row.options.length === 0 ||
        JSON.stringify(groupsOf(row.options).map((g) => [g.name, g.options.map((o) => [o.name, o.price])])) ===
            JSON.stringify(product.modifiers.map((g) => [g.name, g.options.map((o) => [o.name, o.price])]));
    return !(
        product.categoryId === categoryId &&
        product.name === row.name &&
        product.price === row.price &&
        product.taxRateBp === row.taxRateBp &&
        [...product.allergens].sort().join() === [...row.allergens].sort().join() &&
        (product.sku ?? null) === row.sku &&
        product.description === row.description &&
        product.available === row.available &&
        (product.station ?? null) === row.station &&
        (product.imageUrl ?? null) === row.imageUrl &&
        sameModifiers &&
        sameLanguages(row.translations, product.translations)
    );
}

/** Whether writing the row's translations would leave the product's as they are (see `mergeTranslations`). */
function sameLanguages(row: MenuTranslations | undefined, product: MenuTranslations | undefined): boolean {
    return row === undefined || sameTranslations(mergeTranslations(product, row), product);
}

/** Each row against the menu: what importing it would do. */
export function planImport<P extends MenuProduct>(rows: readonly ImportRow[], products: readonly P[], categories: readonly MenuCategory[]): PlannedRow<P>[] {
    return rows.map((row) => {
        const categoryId = categoryKey(row.category, categories);
        const found = findDuplicates({ categoryId, name: row.name, sku: row.sku }, products);
        const same = sameProduct(found);
        // A code says it is the same product even when the name moved; a name only within its category.
        if (same) return { row, status: differs(row, same, categoryId) ? "update" : "unchanged", target: same, duplicates: [] };
        if (found.length > 0) return { row, status: "review", target: null, duplicates: found };
        return { row, status: "create", target: null, duplicates: [] };
    });
}

/** What the person chose for a row under review: write it over a product, add it anyway, or leave it out. */
export type ReviewChoice = { readonly action: "merge"; readonly productId: string } | { readonly action: "keep" } | { readonly action: "skip" };

export interface ImportReport {
    readonly created: number;
    readonly updated: number;
    readonly unchanged: number;
    readonly categories: number;
    readonly skipped: Array<{ row: number; reason: SkipReason }>;
}

/** Codes repeated across rows of one file: the second one would overwrite the first. */
export function repeatedCodes(rows: readonly ImportRow[]): Set<number> {
    const seen = new Set<string>();
    const repeated = new Set<number>();
    for (const row of rows) {
        const code = normalizeCode(row.sku);
        if (!code) continue;
        if (seen.has(code)) repeated.add(row.row);
        seen.add(code);
    }
    return repeated;
}
