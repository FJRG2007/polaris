/**
 * Finding a table or a check on the floor from what is already loaded: a table
 * by its number ("12" finds "Mesa 12"), a check by its number ("#7" or "7"
 * finds pickup 7) or by its name (the bar tab's, the delivery customer's).
 *
 * Every word typed has to match. A number matches the start of a number in the
 * name, so "1" keeps "Mesa 1" and "Mesa 12" but drops "Mesa 21"; a word matches
 * anywhere, accents and case ignored, as the product search does.
 */

import { fold } from "./catalog-csv";
import { searchWords } from "./product-search";

/** Whether `query` finds the item with these names and, for a numbered check, this number. */
export function floorMatch(query: string, names: readonly (string | null | undefined)[], no: number | null = null): boolean {
    const words = searchWords(query.replace(/#/g, " "));
    if (words.length === 0) return true;
    const text = [...names, no === null ? "" : String(no)].map((n) => fold(n ?? "")).join(" ");
    const numbers = text.match(/\d+/g) ?? [];
    return words.every((w) => (/^\d+$/.test(w) ? numbers.some((n) => n.startsWith(w)) : text.includes(w)));
}

/** What a check carries that can find it: the customer it is for. */
interface Named {
    readonly customer?: { readonly name: string } | null;
}

/** A table by its name or number, or by the name of the customer its check is for. */
export function tableFound(query: string, table: { readonly name: string }, order: Named | undefined): boolean {
    return floorMatch(query, [table.name, order?.customer?.name]);
}

/** A check with no table by its number, its name (a bar tab's, a delivery's) or its customer. */
export function checkFound(query: string, order: Named & { readonly label: string; readonly pickupNo: number | null; readonly delivery?: { readonly name: string } | null }): boolean {
    return floorMatch(query, [order.label, order.delivery?.name, order.customer?.name], order.pickupNo);
}
