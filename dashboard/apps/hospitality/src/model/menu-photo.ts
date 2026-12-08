/**
 * A printed menu, read from photos, as the rows of a catalogue import. The
 * document reader turns each photo into lines of text; this reads those lines
 * the way a person reads a menu:
 *
 * - A line with no price that names a section ("ENTRANTES", "Postres:", or a
 *   line after a blank one) opens a category.
 * - A line ending in a price is a product. Dotted leaders ("Croquetas .... 8,50 €")
 *   are dropped and the price goes through `parsePrice`, so 10,00€, 10.00€,
 *   10€ and 10 € all read. A price alone on the next line belongs to the line
 *   before it.
 * - Several prices are sizes: "(media / entera) 6 / 10" names them in
 *   parentheses, a column heading ("Tapa  Media  Racion") names them for the
 *   lines under it.
 * - Variants in parentheses ("Zumo (naranja / pina) 3") or listed under the
 *   product with a dash share its price unless they carry their own.
 * - "S/M", "segun mercado" or a product line with no price at all cannot be
 *   imported and is reported as skipped.
 *
 * A size or variant becomes a required group that takes one option (the shape
 * the product dialog saves, see `modifier-draft.ts`): the product costs the
 * cheapest choice and each option adds the difference.
 *
 * Pure.
 */

import { normalizeName } from "./duplicates";
import { fold, parsePrice } from "./catalog-csv";
import type { ImportOption, ImportRead, ImportRow, SkipReason } from "./catalog-import";

/** The names the reader's language gives to what the menu does not name. */
export interface MenuPhotoLabels {
    /** The category of products listed before any section heading. */
    readonly category: string;
    /** The group of sizes ("Size"). */
    readonly size: string;
    /** The group of variants that share a price ("Choice"). */
    readonly variant: string;
}

const MAX_PRICES = 4;
const PRICE = "(?:€\\s*)?\\d{1,3}(?:[.,]\\d{1,2})?(?:\\s*(?:€|eur(?:os?)?\\b))?";
const PRICES = String.raw`${PRICE}(?:(?:\s*[/|]\s*|\s+)${PRICE})*`;
const TAIL = new RegExp(String.raw`(?:^|[\s:])(${PRICES})\s*$`, "i");
const ONLY_PRICES = new RegExp(String.raw`^(${PRICES})$`, "i");
const PRICE_TOKEN = new RegExp(PRICE, "gi");
/** A price the menu does not print: "S/M", "segun mercado", "consultar", "market price". */
const NO_PRICE = /(?:^|\s)(?:s\s*\/\s*m\.?|s\.\s*m\.?|(?:precio\s+)?seg[uú]n\s+mercado|(?:a\s+)?consultar|market\s+price)\s*$/i;
const LEADER = /(?:\s*[.·…_]\s*){2,}/g;
const BULLET = /^[-–—•·*>]\s*/;
const NUMBERING = /^\d{1,3}\s*[.)]\s+/;
/** Words that only ever name a section, so a line made of them opens one even mid-list. */
const SECTION_WORDS = new Set([
    "entrantes", "entrante", "raciones", "tapas", "para picar", "para compartir", "ensaladas", "sopas", "primeros", "segundos",
    "principales", "platos principales", "carnes", "pescados", "mariscos", "arroces", "pastas", "pizzas", "hamburguesas",
    "bocadillos", "montaditos", "postres", "bebidas", "refrescos", "cervezas", "vinos", "vinos tintos", "vinos blancos",
    "cafes", "infusiones", "licores", "copas", "cocteles", "desayunos", "menu infantil", "guarniciones", "starters",
    "appetizers", "salads", "soups", "mains", "main courses", "desserts", "drinks", "beverages", "beers", "wines", "coffee",
    "sides", "kids menu"
]);
/** Words a column heading uses for sizes: "Tapa  Media  Racion", "Copa / Botella". */
const SIZE_WORDS = new Set([
    "tapa", "pincho", "media", "racion", "entera", "copa", "botella", "cana", "doble", "jarra", "tercio", "pinta",
    "pequena", "mediana", "grande", "individual", "familiar", "small", "medium", "large", "half", "full", "glass", "bottle", "pint"
]);

interface Line {
    readonly row: number;
    /** The line with leaders dropped and spaces collapsed. */
    readonly text: string;
    /** A blank line or the start of a photo came before it. */
    readonly afterBreak: boolean;
}

interface Variant {
    readonly name: string;
    readonly price: number | null;
}

interface Product {
    readonly row: number;
    readonly category: string;
    /** The line as the menu printed it, before its choices were taken out. */
    readonly printed: string;
    /** Listed with a dash: the lines with a dash under it are more products, not its variants. */
    readonly bulleted: boolean;
    name: string;
    price: number | null;
    /** No price, and the menu said why ("S/M"): it will not be filled in by a later line. */
    unpriced: boolean;
    description: string[];
    sizes: Array<{ name: string; price: number }>;
    variants: Variant[];
}

/** Every price of a price run ("6 / 10 €"), in cents; null when one does not read. */
function pricesOf(run: string): number[] | null {
    const tokens = run.match(PRICE_TOKEN) ?? [];
    if (tokens.length === 0 || tokens.length > MAX_PRICES) return null;
    const prices = tokens.map((t) => parsePrice(t.trim()));
    return prices.every((p): p is number => p !== null) ? prices : null;
}

/** A line split into the text before its prices and the prices; prices is empty when it has none. */
function splitPrices(text: string): { name: string; prices: number[] } {
    const tail = TAIL.exec(text);
    const prices = tail ? pricesOf(tail[1] as string) : null;
    if (!tail || !prices) return { name: text, prices: [] };
    return { name: text.slice(0, tail.index).replace(/[\s:\-–]+$/, "").trim(), prices };
}

/** The parts a parenthesis lists as choices ("media / entera", "tinto o blanco"); null when it is a description. */
function choicesOf(inner: string, prices: number): string[] | null {
    const strong = inner.split(/\s*(?:\/|\||\s+o\s+|\s+or\s+)\s*/i).map((p) => p.trim()).filter(Boolean);
    if (strong.length > 1) return strong;
    // Commas list ingredients as often as choices: only one comma per price is taken as sizes.
    const commas = inner.split(/\s*,\s*/).map((p) => p.trim()).filter(Boolean);
    return prices > 1 && commas.length === prices ? commas : null;
}

function isSectionName(text: string): boolean {
    const plain = fold(text).replace(/[:.]+$/, "").trim();
    return SECTION_WORDS.has(plain);
}

/** A heading in capitals, or one ending in a colon. */
function looksLikeHeading(text: string): boolean {
    const letters = text.replace(/[^\p{L}]/gu, "");
    return text.endsWith(":") || (letters.length >= 3 && letters === letters.toUpperCase() && letters !== letters.toLowerCase());
}

/**
 * The sizes a column heading names ("Tapa  Media  Racion", "RACIONES  Media / Entera"),
 * with the section it may open; null when the line ends in fewer than two size words.
 */
function columnHeading(text: string): { section: string; sizes: string[] } | null {
    const parts = text.split(/\s*[/|]\s*|\s+/).map((p) => p.trim()).filter(Boolean);
    let first = parts.length;
    while (first > 0 && SIZE_WORDS.has(fold(parts[first - 1] as string))) first -= 1;
    const sizes = parts.slice(first);
    if (sizes.length < 2 || sizes.length > MAX_PRICES) return null;
    return { section: parts.slice(0, first).join(" ").replace(/[:\-–]+$/, "").trim(), sizes };
}

function clean(text: string): string {
    return text.replace(LEADER, " ").replace(/\s+/g, " ").trim();
}

function linesOf(text: string): Line[] {
    const out: Line[] = [];
    let afterBreak = true;
    text.split(/\r?\n/).forEach((raw, i) => {
        const line = clean(raw);
        if (!line || /^[.·…_\-–—\s]+$/.test(line)) return void (afterBreak = afterBreak || !line);
        out.push({ row: i + 1, text: line, afterBreak });
        afterBreak = false;
    });
    return out;
}

/** A product name with its numbering and trailing punctuation dropped. */
function productName(text: string): string {
    return text.replace(NUMBERING, "").replace(/[\s:\-–.]+$/, "").trim();
}

/** Text that reads as a product's description rather than a product: lower case, a list, or long. */
function looksLikeDescription(text: string): boolean {
    const first = text.charAt(0);
    return (first !== first.toUpperCase() && first === first.toLowerCase() && /\p{L}/u.test(first)) || text.includes(",") || text.length > 45;
}

/**
 * The products a menu's text lists, in the shape of a catalogue import.
 * `text` is the reader's output of every photo, joined with blank lines.
 */
export function readMenuText(text: string, labels: MenuPhotoLabels): ImportRead {
    const lines = linesOf(text);
    const products: Product[] = [];
    let category = labels.category;
    let columns: string[] | null = null;
    let current: Product | null = null;

    const open = (row: number, printed: string, prices: number[], bulleted: boolean): Product => {
        const product: Product = { row, category, printed, bulleted, name: printed, price: null, unpriced: false, description: [], sizes: [], variants: [] };
        let label = printed;
        const paren = /\(([^()]*)\)\s*$/.exec(printed);
        const choices = paren ? choicesOf(paren[1] as string, prices.length) : null;
        if (paren && choices) label = printed.slice(0, paren.index).trim();
        if (prices.length > 1) {
            const names = choices?.length === prices.length ? choices : columns?.length === prices.length ? columns : prices.map((_, i) => `${labels.size} ${i + 1}`);
            product.sizes = prices.map((price, i) => ({ name: names[i] as string, price }));
            if (choices && choices.length !== prices.length) label = printed;
        } else {
            product.price = prices[0] ?? null;
            if (choices) product.variants = choices.map((c) => ({ name: c, price: null }));
        }
        product.name = productName(label) || productName(printed);
        products.push(product);
        return product;
    };

    lines.forEach((line, i) => {
        const next = lines[i + 1];
        const bullet = BULLET.test(line.text);
        const body = bullet ? line.text.replace(BULLET, "") : line.text;

        // A price on a line of its own: the product named on the line before.
        if (ONLY_PRICES.test(body)) {
            const prices = pricesOf(body);
            const waiting = current;
            if (waiting && prices && waiting.price === null && waiting.sizes.length === 0 && waiting.variants.length === 0 && !waiting.unpriced) {
                products.pop();
                current = open(waiting.row, waiting.printed, prices, waiting.bulleted);
                current.description = waiting.description;
            }
            return;
        }

        const { name, prices } = splitPrices(body);
        const heading = prices.length === 0 ? columnHeading(body) : null;
        if (heading) {
            if (heading.section) category = productName(heading.section);
            columns = heading.sizes;
            current = null;
            return;
        }

        // A variant listed under its product: "- Jamon", "- Con queso 4,50".
        if (bullet && current && !current.bulleted && name && prices.length <= 1) {
            current.variants.push({ name: productName(name), price: prices[0] ?? null });
            return;
        }

        if (prices.length > 0) {
            current = open(line.row, name, prices, bullet);
            return;
        }

        if (NO_PRICE.test(body)) {
            current = open(line.row, productName(body.replace(NO_PRICE, "")) || productName(body), [], bullet);
            current.unpriced = true;
            return;
        }

        // No price: a product whose price is on the next line, a section, a description, or a product with no price.
        if (next !== undefined && !next.afterBreak && ONLY_PRICES.test(next.text.replace(BULLET, ""))) {
            current = open(line.row, body, [], bullet);
            return;
        }
        if (!bullet && (isSectionName(body) || looksLikeHeading(body) || line.afterBreak || !current)) {
            category = productName(body) || category;
            columns = null;
            current = null;
            return;
        }
        if (current && !bullet && looksLikeDescription(body)) {
            current.description.push(body);
            return;
        }
        current = open(line.row, body, [], bullet);
    });

    return toRead(products, labels);
}

/** The products as import rows: the cheapest choice is the price, every option adds the difference. */
function toRead(products: readonly Product[], labels: MenuPhotoLabels): ImportRead {
    const rows: ImportRow[] = [];
    const skipped: Array<{ row: number; reason: SkipReason }> = [];
    const seen = new Set<string>();
    for (const p of products) {
        if (!p.name) {
            skipped.push({ row: p.row, reason: "name" });
            continue;
        }
        const choices: Array<{ name: string; price: number | null; group: string }> =
            p.sizes.length > 0
                ? p.sizes.map((s) => ({ ...s, group: labels.size }))
                : p.variants.map((v) => ({ name: v.name, price: v.price ?? p.price, group: labels.variant }));
        const priced = choices.length > 0 ? choices.map((c) => c.price) : [p.price];
        if (priced.some((x) => x === null)) {
            skipped.push({ row: p.row, reason: "price" });
            continue;
        }
        const price = Math.min(...(priced as number[]));
        const key = `${normalizeName(p.category)}\u0000${normalizeName(p.name)}`;
        if (seen.has(key)) {
            skipped.push({ row: p.row, reason: "repeated" });
            continue;
        }
        seen.add(key);
        const options: ImportOption[] = choices.map((c) => ({
            group: c.group.slice(0, 60),
            name: c.name.slice(0, 60),
            price: (c.price as number) - price,
            pick: "one"
        }));
        rows.push({
            row: p.row,
            category: p.category.slice(0, 80),
            name: p.name.slice(0, 120),
            price,
            taxRateBp: 1000,
            allergens: [],
            sku: null,
            description: p.description.join(" ").slice(0, 500),
            available: true,
            station: null,
            imageUrl: null,
            options
        });
    }
    return { rows, skipped, ignored: [], defaultTax: rows.length > 0 };
}
