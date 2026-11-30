/**
 * The units stock is counted in. An item is counted and bought in one unit
 * (a bottle, a kg, a liter); every quantity is stored in that unit's base
 * (unit, g or ml), so a recipe typed in grams for flour bought by the kilo adds
 * up with the sack received. Quantities are rounded to a thousandth of the base
 * on every step, which keeps a long sum of movements from drifting.
 *
 * Pure: the screens and the server share it.
 */

export const STOCK_UNITS = ["unit", "g", "kg", "ml", "l"] as const;
export type StockUnit = (typeof STOCK_UNITS)[number];

/** What a unit measures: things counted, a mass or a volume. */
export type UnitKind = "count" | "mass" | "volume";

const UNITS: Record<StockUnit, { kind: UnitKind; factor: number }> = {
    unit: { kind: "count", factor: 1 },
    g: { kind: "mass", factor: 1 },
    kg: { kind: "mass", factor: 1000 },
    ml: { kind: "volume", factor: 1 },
    l: { kind: "volume", factor: 1000 }
};

export function isStockUnit(value: string): value is StockUnit {
    return (STOCK_UNITS as readonly string[]).includes(value);
}

/** The unit an unknown value is read as (a row stored by a later version). */
export function readUnit(value: string): StockUnit {
    return isStockUnit(value) ? value : "unit";
}

export function unitKind(unit: StockUnit): UnitKind {
    return UNITS[unit].kind;
}

/** How many base units one of `unit` is (1 kg = 1000 g). */
export function unitFactor(unit: StockUnit): number {
    return UNITS[unit].factor;
}

/** The units a quantity of an item in `unit` can be typed in: the same kind. */
export function compatibleUnits(unit: StockUnit): StockUnit[] {
    return STOCK_UNITS.filter((u) => UNITS[u].kind === UNITS[unit].kind);
}

export function compatible(a: StockUnit, b: StockUnit): boolean {
    return UNITS[a].kind === UNITS[b].kind;
}

/** Rounded to a thousandth: what is stored and summed. */
export function roundQuantity(value: number): number {
    const rounded = Math.round(value * 1000) / 1000;
    return Object.is(rounded, -0) ? 0 : rounded;
}

/** A quantity typed in `unit` as base units. */
export function toBase(quantity: number, unit: StockUnit): number {
    return roundQuantity(quantity * unitFactor(unit));
}

/** Base units shown in `unit`. */
export function fromBase(base: number, unit: StockUnit): number {
    return roundQuantity(base / unitFactor(unit));
}

/** Converts between two units of the same kind; null across kinds (grams are not milliliters). */
export function convert(quantity: number, from: StockUnit, to: StockUnit): number | null {
    if (!compatible(from, to)) return null;
    return roundQuantity((quantity * unitFactor(from)) / unitFactor(to));
}

/**
 * The cost in cents of `base` base units of an item that costs `cost` cents per
 * one of its `unit`, unrounded (a recipe adds many of these before rounding).
 */
export function costOf(base: number, unit: StockUnit, cost: number): number {
    return (base / unitFactor(unit)) * cost;
}

/** "1,5", "1.5", "2" -> 1.5; null when it is not a quantity (negative allowed only with `signed`). */
export function parseQuantity(raw: string, signed = false): number | null {
    const text = raw.trim().replace(/\s/g, "");
    if (!/^-?\d*(?:[.,]\d+)?$/.test(text) || !/\d/.test(text)) return null;
    const value = Number(text.replace(",", "."));
    if (!Number.isFinite(value) || Math.abs(value) > 1e9) return null;
    if (value < 0 && !signed) return null;
    return roundQuantity(value);
}
