/**
 * Checks at the bar ("cuentas de barra"): somebody at the counter with no
 * table, known by name or by where they stand. Pure, so the quick places and
 * the name rules are asserted in a test.
 */

/** Places at the counter offered as one tap each. */
export const BAR_SPOTS = 8;

/** A typed tab name as stored: spaces collapsed, at most the label's length. */
export function tabLabel(typed: string): string {
    return typed.replace(/\s+/g, " ").trim().slice(0, 60);
}

/** The counter's places not taken by an open tab ("Bar 1", "Bar 2"...), so a tap never opens a second "Bar 3". */
export function barSpots(name: (n: number) => string, taken: readonly string[]): string[] {
    const used = new Set(taken.map((label) => label.trim().toLowerCase()));
    return Array.from({ length: BAR_SPOTS }, (_, i) => name(i + 1)).filter((spot) => !used.has(spot.toLowerCase()));
}

/** An open check at the bar: no table, no number to call, not a delivery. */
export function isBarTab(order: { readonly tableId: string | null; readonly pickupNo: number | null; readonly channel?: string }): boolean {
    return order.tableId === null && order.pickupNo === null && order.channel !== "delivery";
}
