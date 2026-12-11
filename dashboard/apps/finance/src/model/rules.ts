/**
 * Filing movements under a category on their own.
 *
 * A rule matches who the line names (the counterparty, folded), the concept's
 * identity - its wording minus the digits and month names that change every
 * cycle, so next month's payroll line inherits this month's category - a word
 * or phrase the description contains, or only the amount; any of them can be
 * narrowed to an amount range and to money in or out. A rule is typed by a
 * person or learned from a category somebody picked by hand.
 *
 * When several rules match, the most specific wins: a typed rule over a learned
 * one, then who over concept over description over amount, then a rule with an
 * amount range or a direction over one without, then the longer text. With no
 * rule, a built-in table of well-known merchants files the line under the
 * shelf's own category for that kind of spending ("Supermercado", "Groceries"),
 * only when the shelf has one by such a name. A category picked by hand is
 * never overwritten by any of this: the callers only file movements whose
 * category came from here (`category_source = 'auto'`).
 *
 * Ported from the source app's `lib/category-rules.ts`, `categorization.ts`
 * and `categories/auto.ts`. Pure and client-safe.
 */

import { foldText } from "./text";
import { knownMerchant } from "./merchants";
import { conceptIdentityKey } from "./concept";

export const RULE_KINDS = ["merchant", "concept", "description", "amount"] as const;
export type RuleKind = (typeof RULE_KINDS)[number];
export const RULE_DIRECTIONS = ["any", "in", "out"] as const;
export type RuleDirection = (typeof RULE_DIRECTIONS)[number];

export interface CategoryRuleKey {
    readonly matchType: "merchant" | "concept";
    readonly matchValue: string;
}

export interface CategoryRuleLike {
    readonly id?: string;
    readonly matchType: RuleKind;
    readonly matchValue: string;
    readonly categoryId: string;
    readonly minCents?: number | null;
    readonly maxCents?: number | null;
    readonly direction?: RuleDirection;
    readonly origin?: "typed" | "learned";
}

/** What a rule reads of a movement. */
export interface RuleFacts {
    readonly concept: string;
    readonly counterparty?: string;
    /** Always positive; `direction` says which way. */
    readonly amountCents?: number;
    readonly direction?: "in" | "out" | null;
}

export interface AutoCategory {
    readonly categoryId: string;
    /** The rule that filed it; null when the built-in table did. */
    readonly ruleId: string | null;
    readonly via: "rule" | "builtin";
}

const merchantText = (counterparty: string) => foldText(counterparty).replace(/\s+/g, " ").trim();

/** A description rule's text as stored and compared: folded, letters and digits only. */
export function descriptionKey(text: string): string {
    return foldText(text)
        .replace(/[^a-z0-9]+/g, " ")
        .trim();
}

/** The key a movement is remembered under, or null when it names nothing to remember. */
export function ruleKeyFor(concept: string, counterparty = ""): CategoryRuleKey | null {
    const merchant = merchantText(counterparty);
    if (merchant.length >= 2) return { matchType: "merchant", matchValue: merchant };
    const key = conceptIdentityKey(concept);
    return key ? { matchType: "concept", matchValue: key } : null;
}

/** The text a typed rule is stored under, so it compares with what a movement gives. */
export function storedMatchValue(matchType: RuleKind, raw: string): string {
    if (matchType === "amount") return "";
    if (matchType === "merchant") return merchantText(raw);
    if (matchType === "description") return descriptionKey(raw);
    return conceptIdentityKey(raw) || foldText(raw).trim();
}

const KIND_RANK: Record<RuleKind, number> = { merchant: 3, concept: 2, description: 1, amount: 0 };

function hasWords(haystack: string, needle: string): boolean {
    return needle.length > 0 && ` ${haystack} `.includes(` ${needle} `);
}

function textMatches(rule: CategoryRuleLike, merchant: string, identity: string, description: string): boolean {
    switch (rule.matchType) {
        case "merchant":
            return merchant.length >= 2 && rule.matchValue === merchant;
        case "concept":
            // A rule written by hand ("netflix") files every concept that contains it as a word.
            return identity.length > 0 && (rule.matchValue === identity || (rule.matchValue.length >= 3 && hasWords(identity, rule.matchValue)));
        case "description":
            return rule.matchValue.length >= 2 && (hasWords(description, rule.matchValue) || (merchant.length > 0 && hasWords(descriptionKey(merchant), rule.matchValue)));
        case "amount":
            return true;
    }
}

function amountMatches(rule: CategoryRuleLike, facts: RuleFacts): boolean {
    const bounded = rule.minCents != null || rule.maxCents != null;
    const directed = rule.direction !== undefined && rule.direction !== "any";
    if (!bounded && !directed) return true;
    if (bounded) {
        if (facts.amountCents === undefined) return false;
        if (rule.minCents != null && facts.amountCents < rule.minCents) return false;
        if (rule.maxCents != null && facts.amountCents > rule.maxCents) return false;
    }
    if (directed && facts.direction !== rule.direction) return false;
    return true;
}

/** Higher first: typed, kind, narrowed, longer text, then the text itself so the choice never depends on order. */
function compareRules(a: CategoryRuleLike, b: CategoryRuleLike): number {
    const typed = (rule: CategoryRuleLike) => (rule.origin === "learned" ? 0 : 1);
    const narrowed = (rule: CategoryRuleLike) => (rule.minCents != null || rule.maxCents != null ? 2 : 0) + (rule.direction && rule.direction !== "any" ? 1 : 0);
    return (
        typed(b) - typed(a) ||
        KIND_RANK[b.matchType] - KIND_RANK[a.matchType] ||
        narrowed(b) - narrowed(a) ||
        b.matchValue.length - a.matchValue.length ||
        a.matchValue.localeCompare(b.matchValue) ||
        (a.id ?? "").localeCompare(b.id ?? "")
    );
}

/** Every rule that matches a movement, the one that wins first. */
export function matchingRules(facts: RuleFacts, rules: readonly CategoryRuleLike[]): CategoryRuleLike[] {
    if (rules.length === 0) return [];
    const merchant = merchantText(facts.counterparty ?? "");
    const identity = conceptIdentityKey(facts.concept);
    const description = descriptionKey(facts.concept);
    return rules.filter((rule) => textMatches(rule, merchant, identity, description) && amountMatches(rule, facts)).sort(compareRules);
}

/** The category a stored rule gives this movement, or null when none covers it. */
export function applyRules(concept: string, counterparty: string, rules: readonly CategoryRuleLike[], facts: Omit<RuleFacts, "concept" | "counterparty"> = {}): string | null {
    return matchingRules({ concept, counterparty, ...facts }, rules)[0]?.categoryId ?? null;
}

/**
 * Kinds of spending well-known merchants belong to, each with the names a
 * person gives that category in English and Spanish. A merchant is filed only
 * when the shelf has a category by one of these names; nothing is created.
 */
export const BUILTIN_TOPICS: readonly { readonly topic: string; readonly names: readonly string[]; readonly merchants: readonly string[] }[] = [
    {
        topic: "groceries",
        names: ["groceries", "grocery", "supermarket", "supermercado", "supermercados", "alimentacion", "compra", "comida"],
        merchants: ["Mercadona", "Carrefour", "Lidl", "Aldi", "Eroski", "Alcampo"]
    },
    {
        topic: "dining",
        names: ["restaurants", "restaurant", "dining", "eating out", "food delivery", "restaurantes", "restauracion", "comer fuera", "comida a domicilio"],
        merchants: ["Uber Eats", "Glovo", "Just Eat", "Deliveroo", "McDonald's", "Burger King", "Starbucks"]
    },
    {
        topic: "transport",
        names: ["transport", "transportation", "taxi", "transporte", "movilidad"],
        merchants: ["Uber", "Cabify", "Bolt", "Renfe"]
    },
    {
        topic: "fuel",
        names: ["fuel", "gas", "petrol", "gasolina", "combustible", "carburante"],
        merchants: ["Repsol", "Cepsa", "BP", "Shell"]
    },
    {
        topic: "travel",
        names: ["travel", "trips", "holidays", "viajes", "vacaciones"],
        merchants: ["Airbnb", "Booking.com", "Ryanair", "Vueling", "Iberia"]
    },
    {
        topic: "subscriptions",
        names: ["subscriptions", "subscription", "streaming", "suscripciones", "suscripcion", "ocio digital"],
        merchants: ["Netflix", "Spotify", "Disney+", "HBO Max", "Apple", "Google", "Microsoft", "GitHub", "Adobe", "OpenAI"]
    },
    {
        topic: "games",
        names: ["games", "gaming", "videojuegos", "juegos"],
        merchants: ["Steam", "PlayStation"]
    },
    {
        topic: "shopping",
        names: ["shopping", "online shopping", "compras", "compras online"],
        merchants: ["Amazon", "AliExpress", "El Corte Inglés", "IKEA", "Decathlon", "MediaMarkt"]
    },
    {
        topic: "clothing",
        names: ["clothing", "clothes", "ropa", "moda"],
        merchants: ["Zara", "Primark"]
    },
    {
        topic: "phone",
        names: ["phone", "mobile", "internet", "telecom", "telefono", "movil", "telefonia"],
        merchants: ["Movistar", "Vodafone", "Orange"]
    },
    {
        topic: "utilities",
        names: ["utilities", "energy", "electricity", "suministros", "luz", "energia", "electricidad"],
        merchants: ["Iberdrola", "Endesa", "Naturgy"]
    }
];

/** The shelf's category for each built-in topic, by name; a topic the shelf has no category for is left out. */
export function builtinCategoryMap(categories: readonly { id: string; name: string; kind?: string }[]): Map<string, string> {
    const byName = new Map<string, string>();
    for (const category of categories) {
        if (category.kind === "income") continue;
        const key = descriptionKey(category.name);
        if (key && !byName.has(key)) byName.set(key, category.id);
    }
    const map = new Map<string, string>();
    for (const topic of BUILTIN_TOPICS) {
        const found = topic.names.map((name) => byName.get(name)).find(Boolean);
        if (found) for (const merchant of topic.merchants) map.set(merchant, found);
    }
    return map;
}

/**
 * The category a movement is filed under on its own: the winning rule, else
 * the built-in table for spending at a well-known merchant, else null.
 */
export function autoCategory(facts: RuleFacts, rules: readonly CategoryRuleLike[], builtin: ReadonlyMap<string, string> = new Map()): AutoCategory | null {
    const rule = matchingRules(facts, rules)[0];
    if (rule) return { categoryId: rule.categoryId, ruleId: rule.id ?? null, via: "rule" };
    if (builtin.size === 0 || facts.direction === "in") return null;
    const merchant = knownMerchant(`${facts.counterparty ?? ""} ${facts.concept}`);
    const categoryId = merchant ? builtin.get(merchant.name) : undefined;
    return categoryId ? { categoryId, ruleId: null, via: "builtin" } : null;
}

/** Which way money went for a rule: a transfer counts by the side it is on. */
export function factsDirection(type: "income" | "expense" | "transfer", transferDirection: "in" | "out" | null): "in" | "out" | null {
    if (type === "income") return "in";
    if (type === "expense") return "out";
    return transferDirection;
}
