/**
 * What a supplier charges for one kilogram, one litre or one unit of an
 * article, and whether a new price is worth an alert.
 *
 * A purchase line mixes several things a price comparison must keep apart:
 * the goods themselves, a discount on them, VAT, a returnable deposit and
 * shipping. Only the goods after their discount and before VAT are compared;
 * the rest is stored beside it and never moves the unit price. The amount
 * bought is reduced to one base unit (kg, l or unit) from the line's own unit
 * or its pack size ("24 x 33 cl", "6x1,5l", "5 kg"), so a case of 24 cans and
 * a case of 12 compare per litre.
 *
 * An alert is only raised on a confident match: the same supplier (by tax id
 * first, then by a name it is known by) and the same article (by the
 * supplier's code, then by its name), measured in the same base unit, rising
 * by more than the shelf's threshold. Anything less certain is marked for a
 * person to review and never alerts on its own.
 *
 * Pure and client-safe.
 */

import { normalizeKey } from "./contact-extract";

export const BASE_UNITS = ["kg", "l", "unit"] as const;
export type BaseUnit = (typeof BASE_UNITS)[number];

export const PRICE_STATUSES = ["first", "ok", "alert", "review", "dismissed"] as const;
export type PriceStatus = (typeof PRICE_STATUSES)[number];

export const REVIEW_REASONS = ["supplier", "article", "unit", "measure"] as const;
export type ReviewReason = (typeof REVIEW_REASONS)[number];

export type MatchLevel = "confident" | "review" | "none";

/** The default rise, in basis points, that raises an alert: 5%. */
export const DEFAULT_ALERT_BPS = 500;

interface UnitWord {
    readonly unit: BaseUnit;
    readonly factor: number;
}

const MEASURES: Readonly<Record<string, UnitWord>> = {
    kg: { unit: "kg", factor: 1 },
    kgs: { unit: "kg", factor: 1 },
    kilo: { unit: "kg", factor: 1 },
    kilos: { unit: "kg", factor: 1 },
    g: { unit: "kg", factor: 0.001 },
    gr: { unit: "kg", factor: 0.001 },
    grs: { unit: "kg", factor: 0.001 },
    gramos: { unit: "kg", factor: 0.001 },
    grams: { unit: "kg", factor: 0.001 },
    l: { unit: "l", factor: 1 },
    lt: { unit: "l", factor: 1 },
    lts: { unit: "l", factor: 1 },
    ltr: { unit: "l", factor: 1 },
    litro: { unit: "l", factor: 1 },
    litros: { unit: "l", factor: 1 },
    litre: { unit: "l", factor: 1 },
    liter: { unit: "l", factor: 1 },
    dl: { unit: "l", factor: 0.1 },
    cl: { unit: "l", factor: 0.01 },
    ml: { unit: "l", factor: 0.001 }
};

const UNIT_WORDS = new Set(["u", "ud", "uds", "un", "und", "unid", "unidad", "unidades", "unit", "units", "pc", "pcs", "piece", "pieces", "pieza", "piezas", "ea", "each"]);

/** Words that say "a container of something", whose content the line has to state. */
const PACK_WORDS = new Set(["pack", "packs", "caja", "cajas", "case", "cases", "box", "boxes", "paquete", "paquetes", "bandeja", "bandejas", "fardo", "fardos", "saco", "sacos"]);

const NUMBER = "(\\d+(?:[.,]\\d+)?)";
const MEASURE_WORD = `(${Object.keys(MEASURES).sort((a, b) => b.length - a.length).join("|")})`;
const PACK_PATTERN = new RegExp(`${NUMBER}\\s*[x×*]\\s*${NUMBER}\\s*${MEASURE_WORD}(?![a-z])`, "gi");
const SIZE_PATTERN = new RegExp(`${NUMBER}\\s*${MEASURE_WORD}(?![a-z])`, "gi");

const decimal = (text: string) => Number(text.replace(",", "."));

/** How much one item of the line holds: `count` pieces of `size` base units each. */
export interface PackContent {
    readonly count: number;
    readonly size: number;
    readonly unit: BaseUnit;
}

/**
 * The content a text states - "24 x 33 cl", "6x1,5l", "5 kg", "500 g" - or null
 * when it states none, or more than one and it is not clear which is meant.
 */
export function parsePack(text: string): PackContent | null {
    const lowered = text.toLowerCase();
    const packs = [...lowered.matchAll(PACK_PATTERN)];
    if (packs.length > 1) return null;
    if (packs.length === 1) {
        const [, count, size, word] = packs[0]!;
        const measure = MEASURES[word!]!;
        const content = { count: decimal(count!), size: decimal(size!) * measure.factor, unit: measure.unit };
        return content.count > 0 && content.size > 0 ? content : null;
    }
    const sizes = [...lowered.matchAll(SIZE_PATTERN)];
    if (sizes.length !== 1) return null;
    const [, size, word] = sizes[0]!;
    const measure = MEASURES[word!]!;
    const content = { count: 1, size: decimal(size!) * measure.factor, unit: measure.unit };
    return content.size > 0 ? content : null;
}

/** How much a line bought in its base unit, and whether that reading is certain enough to compare. */
export interface Measured {
    readonly unit: BaseUnit;
    readonly amount: number;
    readonly certain: boolean;
}

/**
 * The line's quantity in base units. A measure unit (kg, g, l, cl...) is read
 * as is; a unit or a pack takes the content from `packSize`, or from the
 * description when that names exactly one; with no content, each item is one
 * unit - certain for a piece, uncertain for a box whose content is unknown.
 */
export function measureLine(line: { readonly quantity: number; readonly unit: string | null; readonly packSize: string | null; readonly description: string }): Measured {
    const word = (line.unit ?? "").trim().toLowerCase().replace(/\.$/, "");
    const measure = MEASURES[word];
    if (measure) return { unit: measure.unit, amount: line.quantity * measure.factor, certain: true };
    const stated = line.packSize?.trim() ? parsePack(line.packSize) : null;
    const pack = stated ?? (line.packSize?.trim() ? null : parsePack(line.description));
    if (pack) return { unit: pack.unit, amount: line.quantity * pack.count * pack.size, certain: true };
    const known = word === "" || UNIT_WORDS.has(word);
    return { unit: "unit", amount: line.quantity, certain: known && !PACK_WORDS.has(word) && !line.packSize?.trim() };
}

/** A purchase line's money, every part in cents of one currency. */
export interface PriceParts {
    /** The goods before any discount, as the line states them. */
    readonly lineCents: number;
    readonly discountCents: number;
    /** VAT rate, in basis points (21% is 2100). */
    readonly vatBps: number;
    /** Whether `lineCents` and `discountCents` include VAT. */
    readonly includesVat: boolean;
    /** A returnable deposit (bottles, kegs, crates): never part of the price. */
    readonly depositCents: number;
    /** Shipping or delivery charged on the line: never part of the price. */
    readonly shippingCents: number;
}

/** The goods after their discount and without VAT: the only amount a price comparison reads. */
export function netGoodsCents(parts: PriceParts): number {
    const after = Math.max(0, parts.lineCents - parts.discountCents);
    return parts.includesVat ? Math.round((after * 10_000) / (10_000 + parts.vatBps)) : after;
}

/** Net cents per base unit, in thousandths of a cent so a few grams of saffron still compare. */
export function baseUnitPriceMilli(netCents: number, measured: Measured): number | null {
    if (!(measured.amount > 0)) return null;
    return Math.round((netCents * 1000) / measured.amount);
}

/** A rise or fall between two unit prices, in basis points of the earlier one. */
export function changeBps(previousMilli: number, currentMilli: number): number | null {
    if (!(previousMilli > 0)) return null;
    return Math.round(((currentMilli - previousMilli) * 10_000) / previousMilli);
}

export interface PriceAssessment {
    readonly status: PriceStatus;
    readonly changeBps: number | null;
    readonly reason: ReviewReason | null;
}

/**
 * Whether a new price is fine, worth an alert, or needs a person. Only a
 * confident supplier and article, a certain measure and the same base unit as
 * the last price compare; a rise above `thresholdBps` alerts, a fall or a
 * small rise is fine. With no earlier price it is the first one.
 */
export function assessPrice(input: {
    readonly supplier: MatchLevel;
    readonly article: MatchLevel;
    readonly measured: Measured;
    readonly currentMilli: number;
    readonly previous: { readonly unit: BaseUnit; readonly milli: number } | null;
    readonly thresholdBps: number;
}): PriceAssessment {
    if (input.supplier === "review") return { status: "review", changeBps: null, reason: "supplier" };
    if (input.article === "review") return { status: "review", changeBps: null, reason: "article" };
    if (!input.previous) return { status: "first", changeBps: null, reason: null };
    if (input.previous.unit !== input.measured.unit) return { status: "review", changeBps: null, reason: "unit" };
    const change = changeBps(input.previous.milli, input.currentMilli);
    if (!input.measured.certain) return { status: "review", changeBps: change, reason: "measure" };
    if (change === null) return { status: "first", changeBps: null, reason: null };
    return { status: change > input.thresholdBps ? "alert" : "ok", changeBps: change, reason: null };
}

/* -------------------------------------------------------------------------- */
/* Who sold it                                                                 */
/* -------------------------------------------------------------------------- */

const EU_PREFIXES = new Set(["AT", "BE", "BG", "CY", "CZ", "DE", "DK", "EE", "EL", "ES", "FI", "FR", "HR", "HU", "IE", "IT", "LT", "LU", "LV", "MT", "NL", "PL", "PT", "RO", "SE", "SI", "SK", "XI"]);

/**
 * A tax id as Finance compares it: uppercase, no separators, and without the
 * EU VAT country prefix, so "ES B-12.345.678" and "B12345678" are one company.
 */
export function taxIdKey(raw: string): string {
    const plain = raw.toUpperCase().replace(/[^A-Z0-9]/g, "");
    const prefix = plain.slice(0, 2);
    return EU_PREFIXES.has(prefix) && plain.length >= 10 && /\d/.test(plain.slice(2)) ? plain.slice(2) : plain;
}

const LEGAL_FORMS = new Set(["SL", "SLU", "SLL", "SA", "SAU", "SC", "SCOOP", "CB", "SLP", "GMBH", "AG", "KG", "LTD", "LIMITED", "PLC", "INC", "LLC", "CORP", "CO", "SAS", "SARL", "SRL", "SPA", "BV", "NV", "OY", "AB", "AS", "LDA"]);

/** A supplier's name as Finance compares it: no accents, no punctuation, no legal form. */
export function supplierKey(name: string): string {
    const words = normalizeKey(name.replace(/[.\-&/'"()]/g, (match) => (match === "." ? "" : " "))).split(" ").filter(Boolean);
    while (words.length > 1 && LEGAL_FORMS.has(words[words.length - 1]!)) words.pop();
    return words.join(" ");
}

export interface SupplierCandidate {
    readonly id: string;
    readonly name: string;
    readonly taxId: string;
    readonly aliases: readonly string[];
}

export interface SupplierMatch {
    readonly id: string | null;
    readonly by: "taxId" | "alias" | null;
    readonly level: MatchLevel;
}

/**
 * The supplier a document names. Its tax id decides first: one contact with
 * it is a confident match. With no tax id match, a name it is known by
 * decides - confident only when exactly one contact answers to it and that
 * contact's own tax id does not contradict the document's.
 */
export function identifySupplier(document: { readonly taxId: string; readonly name: string }, candidates: readonly SupplierCandidate[]): SupplierMatch {
    const tax = taxIdKey(document.taxId);
    if (tax) {
        const byTax = candidates.filter((candidate) => candidate.taxId && taxIdKey(candidate.taxId) === tax);
        if (byTax.length === 1) return { id: byTax[0]!.id, by: "taxId", level: "confident" };
        if (byTax.length > 1) return { id: byTax[0]!.id, by: "taxId", level: "review" };
    }
    const key = supplierKey(document.name);
    if (!key) return { id: null, by: null, level: "none" };
    const byName = candidates.filter((candidate) => [candidate.name, ...candidate.aliases].some((known) => supplierKey(known) === key));
    if (byName.length === 0) return { id: null, by: null, level: "none" };
    const contradicted = tax !== "" && byName[0]!.taxId !== "" && taxIdKey(byName[0]!.taxId) !== tax;
    return { id: byName[0]!.id, by: "alias", level: byName.length === 1 && !contradicted ? "confident" : "review" };
}

/* -------------------------------------------------------------------------- */
/* What was bought                                                             */
/* -------------------------------------------------------------------------- */

const STRIP_SIZES = new RegExp(`${NUMBER}\\s*([x×*]\\s*${NUMBER}\\s*)?${MEASURE_WORD}(?![a-z])`, "gi");

/** An article's name as Finance compares it: no sizes, accents or punctuation, lowercase. */
export function articleKey(description: string): string {
    return normalizeKey(description.toLowerCase().replace(STRIP_SIZES, " ").replace(/[^\p{L}\p{N}\s]/gu, " "))
        .toLowerCase()
        .split(" ")
        .filter((word) => word && !PACK_WORDS.has(word) && !UNIT_WORDS.has(word))
        .join(" ");
}

export interface ArticleCandidate {
    readonly id: string;
    readonly key: string;
    readonly code: string;
}

export interface ArticleMatch {
    readonly id: string | null;
    readonly level: MatchLevel;
}

function overlap(a: string, b: string): number {
    const left = new Set(a.split(" ").filter(Boolean));
    const right = new Set(b.split(" ").filter(Boolean));
    if (left.size === 0 || right.size === 0) return 0;
    let shared = 0;
    for (const word of left) if (right.has(word)) shared += 1;
    return shared / (left.size + right.size - shared);
}

/**
 * The supplier's article a line is: its code first, then the same name. A
 * close name - most of its words shared and clearly closer than any other -
 * is a guess for a person to confirm, never a match.
 */
export function matchArticle(line: { readonly code: string; readonly description: string }, articles: readonly ArticleCandidate[]): ArticleMatch {
    const code = line.code.trim().toUpperCase();
    if (code) {
        const byCode = articles.filter((article) => article.code.toUpperCase() === code);
        if (byCode.length === 1) return { id: byCode[0]!.id, level: "confident" };
    }
    const key = articleKey(line.description);
    if (!key) return { id: null, level: "none" };
    const exact = articles.filter((article) => article.key === key);
    if (exact.length === 1) return { id: exact[0]!.id, level: code && exact[0]!.code && exact[0]!.code.toUpperCase() !== code ? "review" : "confident" };
    const ranked = articles.map((article) => ({ id: article.id, score: overlap(key, article.key) })).sort((a, b) => b.score - a.score);
    const [best, second] = ranked;
    if (best && best.score >= 0.6 && (!second || best.score - second.score >= 0.15)) return { id: best.id, level: "review" };
    return { id: null, level: "none" };
}
