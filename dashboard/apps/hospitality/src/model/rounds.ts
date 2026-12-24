/**
 * "Otra ronda": the lines fired together last time, ready to be taken again.
 * A round is what one send fired, so its lines share one `sentAt`. Pure, so
 * the screen and the tests agree on what the last round was.
 */

import type { ModifierChoiceGroup } from "./modifiers";
import { SET_STATUS } from "./set-menus";

interface FiredLine {
    readonly productId: string | null;
    readonly quantity: number;
    readonly course: number;
    readonly note: string;
    readonly status: string;
    readonly sentAt: string | null;
    readonly modifiers: ReadonlyArray<{ readonly name: string; readonly text?: string }>;
    /** The guest it was for; the repeat goes to the same seat. */
    readonly seat?: number;
    /** Set on a remake, which is never a round of its own. */
    readonly remakeOf?: string | null;
    /** Set on a dish chosen in a set menu. */
    readonly setOf?: string | null;
    /** What it was rung up at: a product priced at sale goes again at the amount typed then. */
    readonly unitPrice?: number;
}

interface Orderable {
    readonly id: string;
    readonly available: boolean;
    readonly modifiers: readonly ModifierChoiceGroup[];
    readonly openPrice?: boolean;
}

export interface RepeatedLine<P> {
    readonly product: P;
    readonly quantity: number;
    readonly course: number;
    readonly note: string;
    readonly seat: number;
    readonly modifierIds: string[];
    /** The words typed for "Other" options last time, by option id; missing when there were none. */
    readonly modifierTexts?: Record<string, string>;
    /** The amount typed last time, for a product priced at sale. */
    readonly price?: number;
}

/**
 * The lines of the most recent send, voided ones and remakes left out. Set
 * menus are left out too: each guest chooses their own dishes again.
 */
export function lastRound<L extends FiredLine>(lines: readonly L[]): L[] {
    const fired = lines.filter((l) => l.sentAt !== null && l.status !== "void" && l.status !== SET_STATUS && !l.setOf && !l.remakeOf);
    const last = fired.reduce<string | null>((at, l) => (at === null || l.sentAt! > at ? l.sentAt : at), null);
    return last === null ? [] : fired.filter((l) => l.sentAt === last);
}

/**
 * The last round as new lines, at today's menu: a product since sold out or
 * removed is left out and counted, so the waiter can say so at the table. The
 * options are found again by name, since a stored line keeps names, not ids.
 */
export function repeatRound<P extends Orderable>(lines: readonly FiredLine[], products: readonly P[]): { lines: RepeatedLine<P>[]; missing: number } {
    const byId = new Map(products.map((p) => [p.id, p]));
    const out: RepeatedLine<P>[] = [];
    let missing = 0;
    for (const line of lastRound(lines)) {
        const product = line.productId ? byId.get(line.productId) : undefined;
        if (!product || !product.available) {
            missing += 1;
            continue;
        }
        const names = new Set(line.modifiers.map((m) => m.name));
        const modifierIds = product.modifiers.flatMap((g) => g.options.filter((o) => names.has(o.name)).map((o) => o.id));
        // An "Other" goes again with the words typed for it; one stored without them is left for the waiter to pick.
        const typed = new Map(line.modifiers.flatMap((m) => (m.text ? [[m.name, m.text] as const] : [])));
        const modifierTexts: Record<string, string> = {};
        for (const g of product.modifiers) for (const o of g.options) if (o.other && typed.has(o.name)) modifierTexts[o.id] = typed.get(o.name)!;
        const picked = modifierIds.filter((id) => !product.modifiers.some((g) => g.options.some((o) => o.id === id && o.other && !modifierTexts[id])));
        out.push({
            product,
            quantity: line.quantity,
            course: line.course,
            note: line.note,
            seat: line.seat ?? 0,
            modifierIds: picked,
            ...(Object.keys(modifierTexts).length > 0 ? { modifierTexts } : {}),
            ...(product.openPrice && line.unitPrice !== undefined ? { price: line.unitPrice } : {})
        });
    }
    return { lines: out, missing };
}

/**
 * The buttons of a category with the venue's best sellers first, so the usual
 * order is the first tap. Ties (and a new venue with no sales) keep the menu's
 * own order, so the grid does not reshuffle for nothing.
 */
export function mostSoldFirst<P extends { readonly sold: number }>(products: readonly P[]): P[] {
    return products
        .map((product, index) => ({ product, index }))
        .sort((a, b) => b.product.sold - a.product.sold || a.index - b.index)
        .map((x) => x.product);
}
