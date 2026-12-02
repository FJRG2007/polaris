/**
 * The amount of a product priced at sale ("Varios"), typed on the till's
 * keypad the way a cash register takes it: every digit shifts in from the
 * right, so 1, 2, 5, 0 reads 12.50. Pure, so the keypad and its tests share it.
 */

/** The most a typed amount may be, in cents: the same ceiling the server accepts. */
export const OPEN_PRICE_MAX = 10_000_000;

/** The digits after one key: a digit or "00" shifts in, "back" takes the last one off; never past the ceiling. */
export function pressKey(digits: string, key: string): string {
    if (key === "back") return digits.slice(0, -1);
    if (!/^\d{1,2}$/.test(key)) return digits;
    const next = (digits + key).replace(/^0+/, "");
    return Number(next || "0") > OPEN_PRICE_MAX ? digits : next;
}

/** The typed digits as cents (an empty keypad is 0). */
export function centsOf(digits: string): number {
    return Number(digits || "0");
}

/** The keypad's starting digits for an amount already typed (changing it starts from there). */
export function digitsOf(cents: number | undefined): string {
    return cents && cents > 0 ? String(Math.min(Math.trunc(cents), OPEN_PRICE_MAX)) : "";
}
