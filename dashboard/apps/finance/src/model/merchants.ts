/**
 * A statement line's concept as a person would say it: "COMPRA TARJ. 4567XXXXXXXX1234
 * AMZN MKTP ES*2K3AB4" is "Amazon". Well-known merchants are recognized by
 * the words their lines carry; anything else is the concept stripped of the
 * bank's prefixes, card masks, dates and reference codes, in title case.
 * Pure and client-safe.
 */

import { foldText } from "./text";

export interface Merchant {
    readonly name: string;
    /** Words that start a word of the line when it is this merchant; any one is enough. */
    readonly words: readonly string[];
    /** Only when the line starts with one of the words: "DIA MALAGA" is Dia, "menu del dia" is not. */
    readonly leading?: boolean;
}

/** Merchants whose lines are hard to read as written, by the words banks print for them. */
export const KNOWN_MERCHANTS: readonly Merchant[] = [
    { name: "Amazon", words: ["amazon", "amzn", "amz mktp", "amazon prime"] },
    { name: "AliExpress", words: ["aliexpress", "alipay"] },
    { name: "Apple", words: ["apple.com", "apple com bill", "itunes"] },
    { name: "Google", words: ["google", "youtube premium"] },
    { name: "YouTube", words: ["youtube"] },
    { name: "Microsoft Store", words: ["microsoft store", "microsoft*store"] },
    { name: "Microsoft", words: ["microsoft", "msft", "xbox"] },
    { name: "GOG", words: ["gog", "gog.com"] },
    { name: "G2A", words: ["g2a", "g2a.com"] },
    { name: "Eneba", words: ["eneba"] },
    { name: "GameBoost", words: ["gameboost"] },
    // Epic bills through its own processor, so the line reads "EPC*FORTNITE" rather than the store.
    { name: "Fortnite", words: ["fortnite", "epc*fortnite"] },
    { name: "Envato", words: ["envato"] },
    { name: "Discord", words: ["discord"] },
    { name: "Claude (Anthropic)", words: ["claude.ai", "anthropic"] },
    { name: "Vinted", words: ["vinted", "mgp*vinted"] },
    { name: "SHEIN", words: ["shein", "shein.com", "eur.shein.com"] },
    { name: "OnlyFans", words: ["onlyfans", "onlyfans.com"] },
    { name: "Netflix", words: ["netflix"] },
    { name: "Spotify", words: ["spotify"] },
    { name: "Disney+", words: ["disney plus", "disneyplus", "disney+"] },
    { name: "HBO Max", words: ["hbo max", "hbomax", "max.com"] },
    { name: "Steam", words: ["steam", "steampowered", "valve"] },
    { name: "PlayStation", words: ["playstation", "sony interactive"] },
    { name: "Uber", words: ["uber trip", "uber *trip", "uber bv"] },
    { name: "Uber Eats", words: ["uber eats", "ubereats"] },
    { name: "Cabify", words: ["cabify"] },
    { name: "Bolt", words: ["bolt.eu", "bolt eu"] },
    { name: "Glovo", words: ["glovo"] },
    { name: "Just Eat", words: ["just eat", "justeat"] },
    { name: "Deliveroo", words: ["deliveroo"] },
    { name: "Airbnb", words: ["airbnb"] },
    { name: "Booking.com", words: ["booking.com", "booking com"] },
    { name: "Ryanair", words: ["ryanair"] },
    { name: "Vueling", words: ["vueling"] },
    { name: "Iberia", words: ["iberia"] },
    { name: "Renfe", words: ["renfe"] },
    { name: "Ouigo", words: ["ouigo"] },
    { name: "Tussam", words: ["tussam"] },
    { name: "Travelcircus", words: ["travelcircus"] },
    { name: "Mercadona", words: ["mercadona"] },
    { name: "Carrefour", words: ["carrefour"] },
    { name: "Lidl", words: ["lidl"] },
    { name: "Aldi", words: ["aldi"] },
    { name: "Eroski", words: ["eroski"] },
    { name: "Dia", words: ["dia"], leading: true },
    { name: "Alcampo", words: ["alcampo"] },
    { name: "El Corte Inglés", words: ["el corte ingles", "corte ingles"] },
    { name: "IKEA", words: ["ikea"] },
    { name: "Decathlon", words: ["decathlon"] },
    { name: "Zara", words: ["zara"] },
    { name: "Primark", words: ["primark"] },
    { name: "MediaMarkt", words: ["mediamarkt", "media markt"] },
    { name: "PcComponentes", words: ["pccomponentes"] },
    { name: "Basic-Fit", words: ["basic fit", "basicfit"] },
    { name: "McDonald's", words: ["mcdonalds", "mc donalds", "mcdonald"] },
    { name: "Burger King", words: ["burger king"] },
    { name: "Starbucks", words: ["starbucks"] },
    { name: "KFC", words: ["kfc"] },
    { name: "Telepizza", words: ["telepizza"] },
    { name: "Domino's Pizza", words: ["dominos", "domino's"] },
    { name: "Goiko", words: ["goiko"] },
    { name: "100 Montaditos", words: ["100 montaditos", "100montaditos"] },
    { name: "Repsol", words: ["repsol"] },
    { name: "Cepsa", words: ["cepsa", "moeve"] },
    { name: "BP", words: ["bp oil", "estacion bp"] },
    { name: "Shell", words: ["shell"] },
    { name: "Movistar", words: ["movistar", "telefonica"] },
    { name: "Vodafone", words: ["vodafone"] },
    { name: "Orange", words: ["orange espagne", "orange spain"] },
    { name: "Iberdrola", words: ["iberdrola"] },
    { name: "Endesa", words: ["endesa"] },
    { name: "Naturgy", words: ["naturgy"] },
    { name: "GitHub", words: ["github"] },
    { name: "Adobe", words: ["adobe"] },
    { name: "OpenAI", words: ["openai", "chatgpt"] },
    // Processors and financiers last: a line naming the shop and whoever billed for it is the shop.
    { name: "Shopify", words: ["shopify*", "shopify.com"] },
    { name: "Segpay", words: ["segpay"] },
    { name: "Aplazame", words: ["aplazame"] },
    { name: "seQura", words: ["sequra"] },
    { name: "Zinia", words: ["zinia"] },
    { name: "Klarna", words: ["klarna"] },
    { name: "Cofidis", words: ["cofidis"] },
    { name: "PayPal", words: ["paypal"] }
];

/** What banks put before the merchant on a card or transfer line. Longest first, so "compra tarj." wins over "compra". */
const PREFIXES = [
    "pago con tarjeta en",
    "pago con tarjeta",
    "compra con tarjeta",
    "compra tarjeta",
    "compra tarj",
    "compra en",
    "compra",
    "pago en",
    "pago movil en",
    "pago",
    "card payment to",
    "card purchase",
    "payment to",
    "purchase at",
    "pos purchase",
    "pos",
    "recibo",
    "adeudo recibo",
    "cargo",
    "transferencia a favor de",
    "transferencia de",
    "transferencia",
    "bizum a favor de",
    "bizum de",
    "bizum",
    "tpv"
];

const LEGAL_SUFFIX = /\b(s\.?\s?l\.?u?|s\.?\s?a\.?u?|sl|sa|slu|sau|ltd|llc|inc|gmbh|bv|s\.?\s?coop)\.?$/i;

/** Whether the line (as `comparable` folds it) names `merchant`. */
function names(folded: string, merchant: Merchant): boolean {
    // A whole word or phrase: "shell" is not "shellfish".
    const has = (word: string) => {
        for (let at = folded.indexOf(` ${word}`); at >= 0; at = folded.indexOf(` ${word}`, at + 1)) {
            if (merchant.leading && at !== 0) return false;
            if (!/[a-z0-9]/.test(folded.charAt(at + word.length + 1))) return true;
        }
        return false;
    };
    return merchant.words.some(has);
}

const comparable = (text: string) => ` ${foldText(text).replace(/[^a-z0-9+.*' ]/g, " ").replace(/\s+/g, " ").trim()} `;

/** The known merchant a line names, or null: the shop before whoever billed for it. */
export function knownMerchant(text: string): Merchant | null {
    const folded = comparable(text);
    return KNOWN_MERCHANTS.find((merchant) => names(folded, merchant)) ?? null;
}

/**
 * Every known merchant a line names, by canonical name. One line often names
 * the shop and the financier or processor that billed it ("Refund from
 * Cofidis Amazon"), so two lines compare on any name in common, never on
 * whichever one the table happens to list first.
 */
export function knownMerchants(text: string): string[] {
    const folded = comparable(text);
    return KNOWN_MERCHANTS.filter((merchant) => names(folded, merchant)).map((merchant) => merchant.name);
}

function titleCase(text: string): string {
    return text
        .toLowerCase()
        .split(" ")
        .map((word) => (word.length <= 2 && word !== "el" && word !== "la" ? word.toUpperCase() : word.charAt(0).toUpperCase() + word.slice(1)))
        .join(" ");
}

/**
 * The merchant a concept names, readable. `counterparty` (who the bank said it
 * was) is tried first when there is one. Empty only for an empty concept.
 */
export function simplifyConcept(concept: string, counterparty = ""): string {
    const known = knownMerchant(`${counterparty} ${concept}`);
    if (known) return known.name;
    const source = counterparty.trim() || concept.trim();
    if (!source) return "";
    let text = source
        // Card masks and long numbers: "4567XXXXXXXX1234", "****1234", "1234567890".
        .replace(/\b\d{4}[x*]{4,}\d{0,4}\b/gi, " ")
        .replace(/[x*]{3,}\d{2,4}\b/gi, " ")
        .replace(/\b\d{6,}\b/g, " ")
        // Dates and times the bank prints into the line.
        .replace(/\b\d{1,2}[/.-]\d{1,2}([/.-]\d{2,4})?\b/g, " ")
        .replace(/\b\d{1,2}:\d{2}(:\d{2})?\b/g, " ")
        // Reference codes after a star or a hash: "*2K3AB4", "#88123".
        .replace(/[*#][a-z0-9]{3,}\b/gi, " ")
        .replace(/[*#]/g, " ")
        .replace(/\s+/g, " ")
        .trim();
    const folded = foldText(text);
    for (const prefix of PREFIXES) {
        if (folded.startsWith(`${prefix} `) || folded.startsWith(`${prefix}.`) || folded.startsWith(`${prefix}:`)) {
            text = text.slice(prefix.length).replace(/^[\s.:,-]+/, "");
            break;
        }
    }
    text = text.replace(LEGAL_SUFFIX, "").replace(/[\s,.-]+$/, "").trim();
    if (!text) return source.slice(0, 80);
    return titleCase(text).slice(0, 80);
}
