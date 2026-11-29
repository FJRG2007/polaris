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
