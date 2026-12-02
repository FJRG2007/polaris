/**
 * Pairing movements that are one event seen twice: the two legs of a move
 * between the shelf's own accounts, and a purchase with the refund that gave
 * it back. Ported from the source app's `lib/transfers/detect.ts` and
 * `lib/transactions/refund.ts`.
 *
 * Both are conservative. A transfer is linked only when the amount and the
 * currency match exactly, the legs sit on different accounts within a few
 * days, and one of them reads like a transfer; a match without that hint, or
 * with two equally close candidates, is counted for review and left alone. A
 * refund is linked only to a purchase of the exact same amount on the same
 * account, naming the same merchant, no later than the refund and within 180
 * days; a partial refund is never linked. Pure and client-safe.
 */

import { foldText } from "./text";

export interface PairingLeg {
    readonly id: string;
    readonly accountId: string | null;
    readonly type: "income" | "expense" | "transfer";
    readonly amountCents: number;
    readonly currency: string;
    /** "YYYY-MM-DD". */
    readonly date: string;
    readonly concept: string;
}

export const TRANSFER_WINDOW_DAYS = 3;
export const REFUND_WINDOW_DAYS = 180;

/** Concepts that name a move between one's own accounts, in the languages the supported banks write. */
const TRANSFER_HINT = /\b(top-?up|traspaso|transferencia|transfer|money transfer|instant access|savings|ahorro|recarga|virement|bonifico|ueberweisung|uberweisung)\b/i;

const dayNumber = (day: string) => Math.round(Date.parse(`${day}T00:00:00Z`) / 86_400_000);
const daysApart = (left: string, right: string) => Math.abs(dayNumber(left) - dayNumber(right));

export interface TransferPairs {
    readonly linked: readonly { outId: string; inId: string }[];
    /** Outflows with a same-amount match that was not linked (no hint, or a tie). */
    readonly toReview: number;
}

/** The transfers among unpaired income and expense movements, oldest outflow first. */
export function pairTransfers(legs: readonly PairingLeg[], windowDays = TRANSFER_WINDOW_DAYS): TransferPairs {
    const key = (leg: PairingLeg) => `${leg.currency}|${leg.amountCents}`;
    const inflows = new Map<string, PairingLeg[]>();
    const outflows: PairingLeg[] = [];
    for (const leg of legs) {
        if (!leg.accountId || leg.amountCents <= 0) continue;
        if (leg.type === "expense") outflows.push(leg);
        else if (leg.type === "income") inflows.set(key(leg), [...(inflows.get(key(leg)) ?? []), leg]);
    }
    outflows.sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
    const used = new Set<string>();
    const linked: { outId: string; inId: string }[] = [];
    let toReview = 0;
    for (const out of outflows) {
        const pool = (inflows.get(key(out)) ?? []).filter((leg) => !used.has(leg.id) && leg.accountId !== out.accountId && daysApart(out.date, leg.date) <= windowDays);
        if (pool.length === 0) continue;
        const hinted = pool.filter((leg) => TRANSFER_HINT.test(out.concept) || TRANSFER_HINT.test(leg.concept));
        if (hinted.length === 0) {
            toReview++;
            continue;
        }
        hinted.sort((a, b) => daysApart(out.date, a.date) - daysApart(out.date, b.date) || a.id.localeCompare(b.id));
        if (hinted.length > 1 && daysApart(out.date, hinted[0]!.date) === daysApart(out.date, hinted[1]!.date)) {
            toReview++;
            continue;
        }
        used.add(hinted[0]!.id);
        linked.push({ outId: out.id, inId: hinted[0]!.id });
    }
    return { linked, toReview };
}

/** "Refund from ...", "Reembolso de ...", "Devolucion ..." at the start of a credit's concept. */
const REFUND_PREFIX = /^\s*(refund(ed)?(\s+(from|of|for))?|reembols\w*(\s+(de|por|del))?|devoluci[oó]n(\s+(de|por|del))?|abono(\s+(de|por|del))?)\b\s*/i;

export function isRefundConcept(concept: string): boolean {
    return REFUND_PREFIX.test(concept);
}

/** A merchant label as compared: the refund marker dropped, then only lowercase letters and digits. */
export function merchantKey(concept: string): string {
    return foldText(concept.replace(REFUND_PREFIX, "")).replace(/[^a-z0-9]/g, "");
}

/** The refund and the purchase name the same merchant; short fragments never match. */
export function sameMerchant(refundConcept: string, purchaseConcept: string): boolean {
    const refund = merchantKey(refundConcept);
    const purchase = merchantKey(purchaseConcept);
    if (refund.length < 3 || purchase.length < 3) return false;
    return refund.includes(purchase) || purchase.includes(refund);
}

export interface RefundCandidate extends PairingLeg {
    /** Already given back by another credit. */
    readonly refunded: boolean;
}

/** Each refund credit with the purchase it gave back, a purchase claimed once. */
export function pairRefunds(refunds: readonly PairingLeg[], purchases: readonly RefundCandidate[], windowDays = REFUND_WINDOW_DAYS): { refundId: string; purchaseId: string }[] {
    const claimed = new Set<string>();
    const pairs: { refundId: string; purchaseId: string }[] = [];
    const ordered = [...refunds].sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
    for (const refund of ordered) {
        if (refund.type !== "income" || !isRefundConcept(refund.concept) || merchantKey(refund.concept).length < 3) continue;
        const match = purchases
            .filter(
                (purchase) =>
                    purchase.type === "expense" &&
                    !purchase.refunded &&
                    !claimed.has(purchase.id) &&
                    purchase.amountCents === refund.amountCents &&
                    purchase.currency === refund.currency &&
                    (refund.accountId === null || purchase.accountId === refund.accountId) &&
                    purchase.date <= refund.date &&
                    dayNumber(refund.date) - dayNumber(purchase.date) <= windowDays &&
                    sameMerchant(refund.concept, purchase.concept)
            )
            // The closest purchase before the refund wins.
            .sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id))[0];
        if (!match) continue;
        claimed.add(match.id);
        pairs.push({ refundId: refund.id, purchaseId: match.id });
    }
    return pairs;
}
