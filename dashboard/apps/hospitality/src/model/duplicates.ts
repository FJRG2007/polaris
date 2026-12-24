/**
 * Likely duplicates of a product, from what the menu already holds: the same
 * code, the same name in the same category once case, accents, spacing and
 * punctuation are set aside, or a name that differs by a typo or a word order.
 *
 * The screen asks this of the menu it has loaded, as the person types or before
 * an import writes anything; the server asks it again of the database, so a
 * duplicate nobody reviewed is never written.
 *
 * Pure.
 */

import { foldText } from "./bulk-price";

export interface Comparable {
    readonly id: string;
    readonly categoryId: string;
    readonly name: string;
    readonly sku: string | null;
}

/**
 * - code: the same code (SKU, barcode or PLU) - the same product
 * - name: the same name in the same category - the same product
 * - similar: a near-identical name in the same category, or the same name in another
 */
export type DuplicateReason = "code" | "name" | "similar";

export interface Duplicate<P extends Comparable = Comparable> {
    readonly product: P;
    readonly reason: DuplicateReason;
    /** 0..1, 1 for code and name. */
    readonly score: number;
}

/** Name as compared: folded, punctuation gone, words in order. */
export function normalizeName(name: string): string {
    return foldText(name)
        .replace(/[^\p{L}\p{N}]+/gu, " ")
        .replace(/\s+/g, " ")
        .trim();
}

export function normalizeCode(code: string | null | undefined): string | null {
    const value = (code ?? "").replace(/\s+/g, "").toLowerCase();
    return value === "" ? null : value;
}

function bigrams(text: string): Map<string, number> {
    const out = new Map<string, number>();
    const padded = ` ${text} `;
    for (let i = 0; i < padded.length - 1; i++) {
        const gram = padded.slice(i, i + 2);
        out.set(gram, (out.get(gram) ?? 0) + 1);
    }
    return out;
}

/** Dice coefficient of character pairs, on names with their words sorted (so "Cola Coca" = "Coca Cola"). */
export function nameSimilarity(a: string, b: string): number {
    const x = normalizeName(a).split(" ").sort().join(" ");
    const y = normalizeName(b).split(" ").sort().join(" ");
    if (x === "" || y === "") return 0;
    if (x === y) return 1;
    const left = bigrams(x);
    const right = bigrams(y);
    let shared = 0;
    let total = 0;
    for (const [gram, count] of left) {
        shared += Math.min(count, right.get(gram) ?? 0);
        total += count;
    }
    for (const count of right.values()) total += count;
    return total === 0 ? 0 : (2 * shared) / total;
}

/** At or above this a name in the same category is offered as a likely duplicate. */
export const SIMILAR_AT = 0.82;

const RANK: Record<DuplicateReason, number> = { code: 0, name: 1, similar: 2 };

/** Every likely duplicate of `candidate` in `existing`, strongest first. `candidate.id` itself is skipped. */
export function findDuplicates<P extends Comparable>(
    candidate: Omit<Comparable, "id"> & { readonly id?: string | null },
    existing: readonly P[],
    limit = 5
): Duplicate<P>[] {
    const code = normalizeCode(candidate.sku);
    const name = normalizeName(candidate.name);
    if (!code && !name) return [];
    const found: Duplicate<P>[] = [];
    for (const product of existing) {
        if (candidate.id && product.id === candidate.id) continue;
        if (code && normalizeCode(product.sku) === code) {
            found.push({ product, reason: "code", score: 1 });
            continue;
        }
        if (!name) continue;
        const same = normalizeName(product.name) === name;
        if (same && product.categoryId === candidate.categoryId) {
            found.push({ product, reason: "name", score: 1 });
            continue;
        }
        const score = same ? 0.99 : product.categoryId === candidate.categoryId ? nameSimilarity(candidate.name, product.name) : 0;
        if (score >= SIMILAR_AT) found.push({ product, reason: "similar", score });
    }
    return found.sort((a, b) => RANK[a.reason] - RANK[b.reason] || b.score - a.score).slice(0, limit);
}

/** The one product a row is without any doubt: same code, or same name in the same category. */
export function sameProduct<P extends Comparable>(found: readonly Duplicate<P>[]): P | null {
    return found.find((d) => d.reason !== "similar")?.product ?? null;
}

/** What the menu-wide scan compares: a product as the menu lists it. */
export interface Scanned extends Comparable {
    /** The shared menu's price, in cents. */
    readonly price: number;
    /** Set for an area's own product; null is the shared menu. */
    readonly areaId?: string | null;
}

/** A group of products that are, without any doubt, the same one. */
export interface DuplicateGroup<P extends Scanned = Scanned> {
    /** code: the same SKU/barcode; same: the same name, category and price. */
    readonly reason: "code" | "same";
    readonly products: readonly P[];
}

function push<T>(map: Map<string, T[]>, key: string, value: T): void {
    const list = map.get(key);
    if (list) list.push(value);
    else map.set(key, [value]);
}

/**
 * The duplicates the menu holds, with no false positives (owner, 2026-12-07):
 * only products that are the same beyond doubt are grouped - the same code, or
 * the same name (case, accents, spacing and punctuation set aside) in the same
 * category at the same price. A near-identical name, the same name at another
 * price ("Caña" and "Caña" at 2.50 and 3.00 are often a small and a large) or
 * in another category is never offered here, and an area's own product is only
 * compared with others of the same area. Nothing is merged: the screen offers
 * it, the person decides.
 *
 * Linear in the menu's size (one pass, keyed maps).
 */
export function duplicateGroups<P extends Scanned>(products: readonly P[]): DuplicateGroup<P>[] {
    const byCode = new Map<string, P[]>();
    const bySame = new Map<string, P[]>();
    for (const p of products) {
        const area = p.areaId ?? "";
        const code = normalizeCode(p.sku);
        if (code) push(byCode, `${area}\u0000${code}`, p);
        const name = normalizeName(p.name);
        if (name) push(bySame, `${area}\u0000${p.categoryId}\u0000${p.price}\u0000${name}`, p);
    }
    const groups: DuplicateGroup<P>[] = [];
    const grouped = new Set<string>();
    for (const list of byCode.values()) {
        if (list.length < 2) continue;
        groups.push({ reason: "code", products: list });
        for (const p of list) grouped.add(p.id);
    }
    for (const list of bySame.values()) {
        const left = list.filter((p) => !grouped.has(p.id));
        if (left.length >= 2) groups.push({ reason: "same", products: left });
    }
    return groups;
}

/** A group's key, the same whatever order its products come in: what "Keep both" remembers. */
export function groupKey(group: { readonly products: readonly { readonly id: string }[] }): string {
    return group.products
        .map((p) => p.id)
        .sort()
        .join(",");
}
