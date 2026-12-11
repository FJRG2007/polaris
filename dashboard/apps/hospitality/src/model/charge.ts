/**
 * The pay screen's one Charge button: what it takes with the way to pay
 * picked, the cash handed over and - for a mixed payment - the part paid in
 * cash, as the payments the server is sent, and the change to give back. One
 * function, so the big figures on the screen and what is charged never
 * disagree.
 *
 * A mixed payment is one charge of two payments sent together (cash first,
 * the rest by the other way), which the server stores in one transaction: the
 * check closes when both are in, or neither is. The tip rides on the second
 * part, the one a terminal or app takes; cash rounding only applies to cash
 * that settles the whole rest of the check, so a mixed payment never rounds.
 *
 * Pure, in cents.
 */

export const MIXED = "mixed";

export interface PlannedPayment {
    readonly method: string;
    readonly amount: number;
    readonly tip: number;
    /** Cash (or a tender that gives change) handed over; 0 for the rest. */
    readonly tendered: number;
}

export interface ChargeInput {
    /** "cash", "card", "bizum", a venue tender's method, or `MIXED`. */
    readonly method: string;
    /** What this payment settles, before the tip. */
    readonly due: number;
    /** What cash settles it with: `due` rounded to the venue's step when it closes the check (model/pricing `cashSettlement`). */
    readonly cashDue: number;
    readonly tip: number;
    /** What the customer handed over, as typed; null when nothing was typed (the exact amount). */
    readonly tendered: number | null;
    /** The method picked hands back change (cash always; a venue tender when set up so). */
    readonly givesChange: boolean;
    /** Mixed: the part paid in cash. */
    readonly cashPart?: number | null;
    /** Mixed: the way the rest is paid; never cash. */
    readonly restMethod?: string | null;
}

export type ChargePlan =
    | { readonly ok: true; readonly payments: PlannedPayment[]; readonly change: number; readonly total: number }
    | { readonly ok: false; readonly reason: "nothing" | "short" | "cashPart" | "restMethod"; readonly short: number; readonly total: number };

/** What the customer pays in all with the method picked: cash pays its rounded amount, anything else the exact one; both with the tip. */
export function chargeTotal(input: Pick<ChargeInput, "method" | "due" | "cashDue" | "tip">): number {
    return (input.method === "cash" ? input.cashDue : input.due) + input.tip;
}

/** The change to hand back: what was handed over beyond what it pays, never negative. */
export function changeFor(total: number, handed: number | null): number {
    return handed === null ? 0 : Math.max(0, handed - total);
}

export function planCharge(input: ChargeInput): ChargePlan {
    const total = chargeTotal(input);
    if (input.due <= 0) return { ok: false, reason: "nothing", short: 0, total };
    if (input.method === MIXED) return planMixed(input);
    if (input.method === "cash") {
        // Nothing typed is the exact amount: one tap on Charge for the common case.
        const handed = input.tendered ?? total;
        if (handed < total) return { ok: false, reason: "short", short: total - handed, total };
        return { ok: true, payments: [{ method: "cash", amount: input.cashDue, tip: input.tip, tendered: handed }], change: handed - total, total };
    }
    if (input.givesChange && input.tendered !== null && input.tendered > 0) {
        if (input.tendered < total) return { ok: false, reason: "short", short: total - input.tendered, total };
        // Handed over only when it is more than the bill, as the server takes it.
        const handed = input.tendered > total ? input.tendered : 0;
        return { ok: true, payments: [{ method: input.method, amount: input.due, tip: input.tip, tendered: handed }], change: changeFor(total, input.tendered), total };
    }
    return { ok: true, payments: [{ method: input.method, amount: input.due, tip: input.tip, tendered: 0 }], change: 0, total };
}

function planMixed(input: ChargeInput): ChargePlan {
    const total = input.due + input.tip;
    const cash = input.cashPart ?? 0;
    // Both parts must hold something: all of it in cash is a cash payment, none of it is the other way.
    if (!Number.isInteger(cash) || cash <= 0 || cash >= input.due) return { ok: false, reason: "cashPart", short: 0, total };
    if (!input.restMethod || input.restMethod === "cash" || input.restMethod === MIXED) return { ok: false, reason: "restMethod", short: 0, total };
    const rest = input.due - cash;
    // Cash handed for the cash part may be more than it: the change comes from it.
    const handed = input.tendered !== null && input.tendered > cash ? input.tendered : cash;
    return {
        ok: true,
        payments: [
            { method: "cash", amount: cash, tip: 0, tendered: handed },
            { method: input.restMethod, amount: rest, tip: input.tip, tendered: 0 }
        ],
        change: handed - cash,
        total
    };
}
