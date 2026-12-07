/**
 * Who a movement was with, read from its concept, and which contact that is.
 * Ported from the source app's `lib/contacts/extract.ts`. Pure and client-safe.
 *
 * Two problems this solves:
 *   1. The same entity appears under different raw strings ("DYMO AGI, SL" vs the
 *      person's renamed "Dymo"). The contact's own name is never overwritten;
 *      matching runs off the raw aliases.
 *   2. Bizum only gives the first name plus surname initials ("JOSE MARIA M.D."),
 *      while transfers carry the full name ("JOSE MARIA MARTINEZ DELGADO"). The two
 *      are linked when - and only when - the given names match exactly and the
 *      surname initials line up in count and order. Anything ambiguous is left
 *      for the caller to skip, never guessed.
 */

export type Direction = "FROM" | "TO";

export interface Counterparty {
    name: string;
    direction: Direction;
}

// Each rule captures the counterparty from a transfer/Bizum-style concept. Card-merchant lines
// (e.g. "McDonald's", "g2a.com") match nothing here on purpose: those are not contacts.
interface Rule {
    re: RegExp;
    // Fixed direction, or the capture group index that holds the preposition deciding it.
    dir: Direction | { group: number; from: RegExp };
    nameGroup: number;
}

const FROM_PREP = /^(?:from|de|recibido)/i;

const RULES: Rule[] = [
    // English
    { re: /^bizum\s+payment\s+(from|to)\b\s*:?\s*(.+)$/i, dir: { group: 1, from: FROM_PREP }, nameGroup: 2 },
    { re: /^payment\s+(from|to)\b\s*:?\s*(.+)$/i, dir: { group: 1, from: FROM_PREP }, nameGroup: 2 },
    { re: /^transfer\s+(from|to)\b\s+(.+)$/i, dir: { group: 1, from: FROM_PREP }, nameGroup: 2 },
    { re: /^(?:money\s+)?received\s+from\s+(.+)$/i, dir: "FROM", nameGroup: 1 },
    { re: /^(?:money\s+)?sent\s+to\s+(.+)$/i, dir: "TO", nameGroup: 1 },
    // Spanish
    { re: /^bizum\s+(de|a|para)\b\s*:?\s*(.+)$/i, dir: { group: 1, from: FROM_PREP }, nameGroup: 2 },
    { re: /^transferencia\s+(de|a|para)\b\s+(.+)$/i, dir: { group: 1, from: FROM_PREP }, nameGroup: 2 },
    { re: /^(?:pago|abono|ingreso)\s+(?:recibido\s+)?de\s+(.+)$/i, dir: "FROM", nameGroup: 1 },
    { re: /^(?:pago|env[ií]o|transferencia)\s+(?:a|para)\s+(.+)$/i, dir: "TO", nameGroup: 1 },
    { re: /^recibido\s+de\s+(.+)$/i, dir: "FROM", nameGroup: 1 },
    { re: /^enviado\s+a\s+(.+)$/i, dir: "TO", nameGroup: 1 },
];

// Captures that are not a real counterparty even though a rule matched (the payment method itself, a
// masked card, an internal move, an unknown party).
const REJECT = new Set(["bizum", "unknown", "desconocido", "n/a", "na", "cash", "efectivo", "atm", "cajero"]);

// Counterparties that surface under several legal-entity strings (payment processors, platforms) but
// are, for the user's purposes, a single contact - e.g. "PAYPAL" and "PAYPAL EUROPE S.A.R.L. ET CIE
// S.C.A". Any extracted name matching the pattern is collapsed to the canonical display name, so every
// variant (existing and future) links to one contact during detection. Patterns are tested against the
// normalizeKey form (accent/dot/case-insensitive), so dots and casing in the raw string don't matter.
const PROVIDER_ALIASES: { canonical: string; test: RegExp }[] = [
    { canonical: "PayPal", test: /\bPAYPAL\b/ },
];

// Maps a counterparty name to its canonical provider name when it matches a known provider, else
// returns it unchanged.
function canonicalizeProvider(name: string): string {
    const key = normalizeKey(name);
    const provider = PROVIDER_ALIASES.find(({ test }) => test.test(key));
    return provider ? provider.canonical : name;
}

/** Extracts the counterparty (name + direction of money flow) from a statement concept, or null. */
export function extractCounterparty(concept: string | null | undefined): Counterparty | null {
    const text = (concept ?? "").trim();
    if (!text) return null;

    for (const rule of RULES) {
        const m = text.match(rule.re);
        if (!m) continue;
        const name = cleanName(m[rule.nameGroup] ?? "");
        if (!isValidName(name)) return null;
        const direction =
            typeof rule.dir === "string" ? rule.dir : rule.dir.from.test(m[rule.dir.group] ?? "") ? "FROM" : "TO";
        return { name: canonicalizeProvider(name), direction };
    }
    return null;
}

/** Trims, unwraps quotes, strips surrounding punctuation and collapses whitespace. Keeps original case. */
export function cleanName(raw: string): string {
    return raw
        .replace(/["']/g, "")
        .replace(/\s+/g, " ")
        .replace(/^[\s.,;:/\\-]+/, "")
        .replace(/[\s.,;:/\\-]+$/, "")
        .trim()
        .slice(0, 120);
}

// True when the cleaned capture is a usable person/company name (has letters, is not a method/placeholder
// token, and is not a masked card or pure reference number).
function isValidName(name: string): boolean {
    if (name.length < 2) return false;
    if (REJECT.has(name.toLowerCase())) return false;
    if (/^[*\d\s.-]+$/.test(name)) return false;
    const letters = name.replace(/[^\p{L}]/gu, "");
    return letters.length >= 2;
}

/** Accent-, case- and dot-insensitive key used for exact-match comparisons. */
export function normalizeKey(name: string): string {
    return name
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toUpperCase()
        .replace(/[.,]/g, " ")
        .replace(/\s+/g, " ")
        .trim();
}

// After tokenization, an initial is a single letter. Dots are token separators (see tokenize), so the
// Bizum forms "JOSE MARIA M.D.", "ELISABETH.G.G" and "RAHMA F" all reduce to a word run followed by
// single-letter tokens. Multi-letter tokens without dots ("SL", "AGI", "DELGADO") never become initials,
// so a company suffix like ", SL" stays part of the name.
function isInitialToken(token: string): boolean {
    return token.length === 1 && /^[A-Z]$/.test(token);
}

// Splits on whitespace, commas AND dots, so "ELISABETH.G.G" -> ["ELISABETH","G","G"] and
// "M.D." -> ["M","D"]. Surname initials therefore always surface as single-letter tokens.
function tokenize(name: string): string[] {
    return name
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toUpperCase()
        .split(/[\s,.]+/)
        .filter(Boolean);
}

interface ParsedName {
    given: string[];
    // Surname initials in order (letters only), present only for a clean partial name.
    initials: string[];
    isPartial: boolean;
}

/** Splits a name into given tokens + trailing surname initials. isPartial only for the Bizum-style form. */
export function parseName(name: string): ParsedName {
    const tokens = tokenize(name);
    const given: string[] = [];
    let i = 0;
    while (i < tokens.length && !isInitialToken(tokens[i]!)) {
        given.push(tokens[i]!);
        i += 1;
    }
    const trailing = tokens.slice(i);
    const cleanPartial = trailing.length > 0 && trailing.every(isInitialToken) && given.length > 0;
    const initials = cleanPartial ? trailing.flatMap((t) => t.replace(/\./g, "").split("")) : [];
    return { given, initials, isPartial: cleanPartial };
}

/**
  * Whether a partial name ("RAHMA F", "ELISABETH G G", "JOSE MARIA M D") is the same entity as a full
  * name ("RAHMA FELLAH AYAT", "ELISABETH GONZALEZ GONZALEZ", "JOSE MARIA MARTINEZ DELGADO").
  *
  * Conservative but not rigid: the given names must match exactly, and the partial's surname initials
  * must match the leading surnames of the full name in order. The partial may abbreviate only the FIRST
  * surname(s) - Bizum often drops later surnames - so the full name is allowed extra trailing surnames.
  * The full side must carry real surnames (no bare initials), and a partial never matches another partial.
  * Any residual ambiguity (more than one full candidate) is resolved by the caller, not here.
  */
export function partialMatchesFull(partial: string, full: string): boolean {
    const p = parseName(partial);
    if (!p.isPartial) return false;

    const fullTokens = tokenize(full);
    if (fullTokens.some(isInitialToken)) return false; // the "full" side must carry real surnames
    // The full name must have every given token plus at least one surname per provided initial.
    if (fullTokens.length < p.given.length + p.initials.length) return false;

    const fullGiven = fullTokens.slice(0, p.given.length);
    if (fullGiven.some((tok, idx) => tok !== p.given[idx])) return false;

    const leadingSurnames = fullTokens.slice(p.given.length, p.given.length + p.initials.length);
    return leadingSurnames.every((tok, idx) => tok[0] === p.initials[idx]);
}

export interface ContactLike {
    id: string;
    name: string;
    aliases: string[];
}

export type MatchResult =
    | { kind: "exact" | "partial"; contactId: string }
    | { kind: "ambiguous" }
    | null;

// All comparable strings for a contact: its name plus every recorded alias.
const keysFor = (c: ContactLike): string[] => [c.name, ...c.aliases];

/**
  * Resolves an extracted name to one of the given contacts.
  *  - exact: a name/alias normalizes identically.
  *  - partial: exactly one contact is the full/partial counterpart of the extracted name.
  *  - ambiguous: more than one contact could be the counterpart (caller should skip, not guess).
  */
export function matchContact(name: string, contacts: ContactLike[]): MatchResult {
    const key = normalizeKey(name);

    for (const c of contacts) {
        if (keysFor(c).some((k) => normalizeKey(k) === key)) return { kind: "exact", contactId: c.id };
    }

    const extracted = parseName(name);
    const matches = new Set<string>();
    for (const c of contacts) {
        const linked = keysFor(c).some((alias) =>
            extracted.isPartial ? partialMatchesFull(name, alias) : partialMatchesFull(alias, name)
        );
        if (linked) matches.add(c.id);
    }

    if (matches.size === 1) return { kind: "partial", contactId: [...matches][0]! };
    if (matches.size > 1) return { kind: "ambiguous" };
    return null;
}
