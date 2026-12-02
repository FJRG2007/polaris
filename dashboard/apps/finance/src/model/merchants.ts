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
}

/** Merchants whose lines are hard to read as written, by the words banks print for them. */
export const KNOWN_MERCHANTS: readonly Merchant[] = [
    { name: "Amazon", words: ["amazon", "amzn", "amz mktp", "amazon prime"] },
    { name: "AliExpress", words: ["aliexpress", "alipay"] },
    { name: "Apple", words: ["apple.com", "apple com bill", "itunes"] },
    { name: "Google", words: ["google", "youtube premium"] },
    { name: "Microsoft", words: ["microsoft", "msft", "xbox"] },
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
    { name: "PayPal", words: ["paypal"] },
    { name: "Mercadona", words: ["mercadona"] },
    { name: "Carrefour", words: ["carrefour"] },
    { name: "Lidl", words: ["lidl"] },
    { name: "Aldi", words: ["aldi"] },
    { name: "Eroski", words: ["eroski"] },
    { name: "Alcampo", words: ["alcampo"] },
    { name: "El Corte Inglés", words: ["el corte ingles", "corte ingles"] },
    { name: "IKEA", words: ["ikea"] },
    { name: "Decathlon", words: ["decathlon"] },
    { name: "Zara", words: ["zara"] },
    { name: "Primark", words: ["primark"] },
    { name: "MediaMarkt", words: ["mediamarkt", "media markt"] },
    { name: "McDonald's", words: ["mcdonalds", "mc donalds", "mcdonald"] },
    { name: "Burger King", words: ["burger king"] },
    { name: "Starbucks", words: ["starbucks"] },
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
    { name: "OpenAI", words: ["openai", "chatgpt"] }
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

/** The known merchant a line names, or null. */
export function knownMerchant(text: string): Merchant | null {
    const folded = ` ${foldText(text).replace(/[^a-z0-9+.*' ]/g, " ").replace(/\s+/g, " ")} `;
    // A whole word or phrase: "shell" is not "shellfish".
    const has = (word: string) => {
        for (let at = folded.indexOf(` ${word}`); at >= 0; at = folded.indexOf(` ${word}`, at + 1)) {
            if (!/[a-z0-9]/.test(folded.charAt(at + word.length + 1))) return true;
        }
        return false;
    };
    return KNOWN_MERCHANTS.find((merchant) => merchant.words.some(has)) ?? null;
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
