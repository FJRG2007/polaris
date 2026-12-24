/**
 * Which movement paid which billing period of a subscription, and which
 * periods went unpaid. Ported from the source app's `lib/subscriptions/matching.ts`
 * and `reconcile.ts`, on Finance's own primitives (`cycle.ts`, `matching.ts`,
 * `concept.ts`).
 *
 * A period starts on a billing day and ends the day before the next one. A
 * charge a few days early still pays the period it was for (banks post card
 * charges before the billing day), so a movement is placed with a grace of up
 * to three days, never more than a third of the cycle. Client-safe.
 */

import { amountScore } from "./matching";
import { conceptsDescribeSameMovement } from "./concept";
import { CYCLE_DAYS, addDays, dayNumber, stepCycle, type Cycle } from "./cycle";

/** How close an amount must be to the expected charge: 85 %, so a price rise of a few cents still pays. */
const AMOUNT_FLOOR = 0.85;
/** When the payee is certain (the same contact or concept key), a price change up to half still counts. */
const KNOWN_PAYEE_FLOOR = 0.5;

export function graceDays(cycle: Cycle): number {
    return Math.min(3, Math.floor(CYCLE_DAYS[cycle] / 3));
}

/** The first day of the period of a series anchored on `anchor` that `date` falls in. */
export function periodStartFor(anchor: string, cycle: Cycle, date: string): string {
    let count = Math.floor((dayNumber(date) - dayNumber(anchor)) / CYCLE_DAYS[cycle]);
    // The estimate is within one step; walk to the exact period.
    for (let guard = 0; stepCycle(anchor, cycle, count) > date && guard < 4; guard++) count--;
    for (let guard = 0; stepCycle(anchor, cycle, count + 1) <= date && guard < 4; guard++) count++;
    return stepCycle(anchor, cycle, count);
}

/** The period a charge on `date` pays: the one it falls in once the early grace is applied. */
export function chargePeriod(anchor: string, cycle: Cycle, date: string): string {
    return periodStartFor(anchor, cycle, addDays(date, graceDays(cycle)));
}

export interface ChargeSubscription {
    readonly id: string;
    readonly name: string;
    readonly currency: string;
    readonly cycle: Cycle;
    /** Any billing day of the series; periods are counted from it. */
    readonly anchor: string;
    readonly startDate: string;
    readonly endDate: string | null;
    readonly contactId: string | null;
    readonly conceptKey: string;
    /** What one charge is expected to cost: the list price and today's effective one. */
    readonly expectedCents: readonly number[];
}

export interface ChargeMovement {
    readonly id: string;
    readonly date: string;
    readonly type: "income" | "expense" | "transfer";
    readonly amountCents: number;
    readonly currency: string;
    readonly concept: string;
    readonly conceptKey: string;
    readonly contactId: string | null;
}

export interface ChargeLink {
    readonly subscriptionId: string;
    readonly movementId: string;
    readonly periodStart: string;
}

/** Whether `movement` reads as a charge of `subscription`, ignoring which period. */
export function isCharge(subscription: ChargeSubscription, movement: ChargeMovement): boolean {
    if (movement.type !== "expense" || movement.currency !== subscription.currency) return false;
    const grace = graceDays(subscription.cycle);
    if (movement.date < addDays(subscription.startDate, -grace)) return false;
    if (subscription.endDate && movement.date > addDays(subscription.endDate, grace)) return false;
    const knownPayee = Boolean((subscription.contactId && subscription.contactId === movement.contactId) || (subscription.conceptKey && subscription.conceptKey === movement.conceptKey));
    if (!knownPayee && !conceptsDescribeSameMovement(subscription.name, movement.concept)) return false;
    const best = Math.max(0, ...subscription.expectedCents.map((expected) => amountScore(expected, movement.amountCents)));
    return best >= (knownPayee ? KNOWN_PAYEE_FLOOR : AMOUNT_FLOOR);
}

/**
 * New links for `movements` (oldest first wins a period): a movement already
 * linked, or a period already paid, is left as it is. A movement that reads
 * as a charge of two subscriptions links to neither, since guessing would
 * mark the other one unpaid.
 */
export function matchCharges(subscriptions: readonly ChargeSubscription[], movements: readonly ChargeMovement[], existing: readonly ChargeLink[]): ChargeLink[] {
    const linkedMovements = new Set(existing.map((link) => link.movementId));
    const paid = new Set(existing.map((link) => `${link.subscriptionId}|${link.periodStart}`));
    const out: ChargeLink[] = [];
    for (const movement of [...movements].sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id))) {
        if (linkedMovements.has(movement.id)) continue;
        const candidates = subscriptions.filter((subscription) => isCharge(subscription, movement));
        if (candidates.length !== 1) continue;
        const subscription = candidates[0]!;
        const periodStart = chargePeriod(subscription.anchor, subscription.cycle, movement.date);
        const key = `${subscription.id}|${periodStart}`;
        if (paid.has(key)) continue;
        paid.add(key);
        linkedMovements.add(movement.id);
        out.push({ subscriptionId: subscription.id, movementId: movement.id, periodStart });
    }
    return out;
}

export interface PeriodStatus {
    readonly periodStart: string;
    readonly paid: boolean;
    readonly movementId: string | null;
}

/**
 * The last `count` periods that have started by `today`, newest first, each
 * paid or not. A period still inside its grace (its charge may yet post) is
 * left out, and so is any before the subscription started.
 */
export function periodStatuses(subscription: Pick<ChargeSubscription, "anchor" | "cycle" | "startDate" | "endDate">, links: readonly { periodStart: string; movementId: string }[], today: string, count = 6): PeriodStatus[] {
    const byPeriod = new Map(links.map((link) => [link.periodStart, link.movementId]));
    const last = subscription.endDate && subscription.endDate < today ? subscription.endDate : addDays(today, -graceDays(subscription.cycle));
    const first = periodStartFor(subscription.anchor, subscription.cycle, subscription.startDate);
    const out: PeriodStatus[] = [];
    let start = periodStartFor(subscription.anchor, subscription.cycle, last);
    for (let guard = 0; out.length < count && start >= first && guard < count * 2; guard++) {
        const movementId = byPeriod.get(start) ?? null;
        out.push({ periodStart: start, paid: movementId !== null, movementId });
        // From the anchor, not from this start: a 31st clipped to the 28th must not stay the 28th.
        start = periodStartFor(subscription.anchor, subscription.cycle, addDays(start, -1));
    }
    return out;
}
