/**
 * Stock items from a spreadsheet, the way the menu is imported: the first row
 * names the columns (in English or Spanish, accents and case ignored), every
 * other row is an item, and a row that cannot be read is skipped with its
 * line number and why, never guessed. Quantities in the sheet are in the
 * item's own unit (2 kg, 12 bottles) and leave here in base units; prices are
 * per one of that unit, in the sheet's currency.
 *
 * Pure: the screen reads the file, shows what will happen, and sends the rows.
 */

import { fold, parsePrice } from "./catalog-csv";
import { parseQuantity, toBase, type StockUnit } from "./stock-units";
import type { StockImportRow } from "./stock-schemas";

export const STOCK_IMPORT_FIELDS = ["name", "unit", "sku", "barcode", "cost", "category", "low", "par", "onHand"] as const;
export type StockImportField = (typeof STOCK_IMPORT_FIELDS)[number];

const ALIASES: Record<StockImportField, readonly string[]> = {
    name: ["name", "nombre", "item", "articulo", "producto", "ingrediente", "descripcion"],
    unit: ["unit", "unidad", "unidades", "medida", "uom"],
    sku: ["sku", "codigo", "code", "referencia", "ref"],
    barcode: ["barcode", "ean", "codigo de barras", "cod barras", "gtin", "upc"],
    cost: ["cost", "coste", "costo", "precio", "precio coste", "precio de coste", "unit cost", "price"],
    category: ["category", "categoria", "familia", "grupo", "tipo"],
    low: ["low", "minimo", "stock minimo", "min", "threshold", "aviso", "reorder point"],
    par: ["par", "maximo", "stock maximo", "max", "objetivo", "par level"],
    onHand: ["on hand", "stock", "existencias", "cantidad", "quantity", "qty", "inicial"]
};

const UNIT_WORDS: Record<string, StockUnit> = {
    "": "unit",
    unit: "unit", units: "unit", u: "unit", ud: "unit", uds: "unit", un: "unit", unidad: "unit", unidades: "unit",
    pcs: "unit", pc: "unit", ea: "unit", each: "unit", botella: "unit", botellas: "unit", bottle: "unit", lata: "unit", latas: "unit",
    g: "g", gr: "g", grs: "g", gramo: "g", gramos: "g", gram: "g", grams: "g",
    kg: "kg", kgs: "kg", kilo: "kg", kilos: "kg", kilogramo: "kg", kilogramos: "kg",
    ml: "ml", mililitro: "ml", mililitros: "ml",
    l: "l", lt: "l", lts: "l", litro: "l", litros: "l", litre: "l", liter: "l", litres: "l", liters: "l"
};

/** A unit as people write it, or null when it is none of ours. */
export function readUnitWord(raw: string): StockUnit | null {
    return UNIT_WORDS[fold(raw).replace(/\.$/, "")] ?? null;
}

export type StockColumns = Partial<Record<StockImportField, number>>;

/** Which column holds each field, from the header row. */
export function stockColumns(header: readonly string[]): StockColumns {
    const out: StockColumns = {};
    header.forEach((cell, index) => {
        const key = fold(cell).replace(/[_\-.]+/g, " ").replace(/\s+/g, " ");
        for (const field of STOCK_IMPORT_FIELDS) {
            if (out[field] === undefined && ALIASES[field].includes(key)) {
                out[field] = index;
                return;
            }
        }
    });
    return out;
}

export type StockSkip = "name" | "unit" | "cost" | "quantity" | "repeated";

export interface StockImportRead {
    readonly rows: StockImportRow[];
    /** Sheet line numbers (1 = the header) and why each was left out. */
    readonly skipped: ReadonlyArray<{ readonly line: number; readonly reason: StockSkip }>;
    /** False when the sheet has no column for the name: nothing can be read. */
    readonly named: boolean;
}

export function readStockRows(table: readonly string[][]): StockImportRead {
    const [header = [], ...body] = table;
    const columns = stockColumns(header);
    if (columns.name === undefined) return { rows: [], skipped: [], named: false };
    const rows: StockImportRow[] = [];
    const skipped: Array<{ line: number; reason: StockSkip }> = [];
    const seen = new Set<string>();
    const cell = (row: readonly string[], field: StockImportField) => {
        const at = columns[field];
        return at === undefined ? "" : (row[at] ?? "").trim();
    };
    body.forEach((row, index) => {
        const line = index + 2;
        const name = cell(row, "name");
        if (!name) return skipped.push({ line, reason: "name" });
        const unit = readUnitWord(cell(row, "unit"));
        if (!unit) return skipped.push({ line, reason: "unit" });
        const costText = cell(row, "cost");
        const cost = costText ? parsePrice(costText) : 0;
        if (cost === null) return skipped.push({ line, reason: "cost" });
        const amounts = (["low", "par", "onHand"] as const).map((field) => {
            const raw = cell(row, field);
            if (!raw) return { ok: true, value: null };
            const value = parseQuantity(raw);
            return value === null ? { ok: false, value: null } : { ok: true, value: toBase(value, unit) };
        });
        if (amounts.some((a) => !a.ok)) return skipped.push({ line, reason: "quantity" });
        const key = fold(name);
        if (seen.has(key)) return skipped.push({ line, reason: "repeated" });
        seen.add(key);
        rows.push({
            name: name.slice(0, 120),
            unit,
            sku: cell(row, "sku").slice(0, 64) || null,
            barcode: cell(row, "barcode").slice(0, 64) || null,
            cost,
            category: cell(row, "category").slice(0, 60),
            low: amounts[0]!.value,
            par: amounts[1]!.value,
            onHand: amounts[2]!.value
        });
    });
    return { rows, skipped, named: true };
}
