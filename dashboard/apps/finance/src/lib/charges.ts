/**
 * Subscription charges linked to their billing periods (`model/charges.ts`):
 * matched after every import or sync that finds recurring movements, and by
 * hand from the Subscriptions screen, where each running subscription shows
 * its last periods paid or missing. A link a person made is never undone by
 * the matcher; a movement or subscription removed takes its links with it.
 *
 * Server-only.
 */

import { logChange } from "./history";
import { addDays } from "../model/cycle";
import { FinanceRefusal } from "./errors";
import { isUniqueViolation } from "./setup";
import { cents, day, financeDb } from "./db";
import type { FinanceActor } from "./access";
import { conceptIdentityKey } from "../model/concept";
import type { SubscriptionView } from "../model/views";
import { chargePeriod, graceDays, isCharge, matchCharges, periodStatuses, type ChargeMovement, type ChargeSubscription } from "../model/charges";

const LOOKBACK_DAYS = 400;
/** Periods shown per subscription. */
export const SHOWN_PERIODS = 4;

interface ConceptRow {
    id: string;
    concept_key: string;
}

export function chargeSubscription(one: SubscriptionView, conceptKey: string): ChargeSubscription {
    return {
        id: one.id,
        name: one.name,
        currency: one.currency,
        cycle: one.cycle,
        anchor: one.nextBilling,
        startDate: one.startDate,
        endDate: one.endDate,
        contactId: one.contactId,
        conceptKey,
        expectedCents: [one.priceCents, one.effectiveCents].filter((value) => value > 0)
    };
}

async function chargeSubscriptions(actor: FinanceActor, subscriptions: readonly SubscriptionView[]): Promise<ChargeSubscription[]> {
    const db = await financeDb();
    const keys = await db.query<ConceptRow>("SELECT id::text AS id, concept_key FROM subscription WHERE shelf_key = $1 LIMIT 1000", actor.shelf.key);
    const byId = new Map(keys.map((row) => [row.id, row.concept_key]));
    return subscriptions.map((one) => chargeSubscription(one, byId.get(one.id) ?? ""));
}

async function expenseMovements(actor: FinanceActor, from: string, to: string): Promise<ChargeMovement[]> {
    const db = await financeDb();
    const rows = await db.query<{ id: string; date: unknown; type: ChargeMovement["type"]; amount_cents: unknown; currency: string; concept: string; contact_id: string | null }>(
        `SELECT id::text AS id, date, type, amount_cents, currency, concept, contact_id::text AS contact_id FROM movement
          WHERE shelf_key = $1 AND type = 'expense' AND refunded = false AND date BETWEEN $2::date AND $3::date ORDER BY date LIMIT 50000`,
        actor.shelf.key,
        from,
        to
    );
    return rows.map((row) => ({ id: row.id, date: day(row.date), type: row.type, amountCents: cents(row.amount_cents), currency: row.currency.trim(), concept: row.concept, conceptKey: conceptIdentityKey(row.concept), contactId: row.contact_id }));
}

/** Links every charge of the last 400 days that clearly pays one period of one subscription. */
export async function linkCharges(actor: FinanceActor, subscriptions: readonly SubscriptionView[], now: string): Promise<number> {
    if (subscriptions.length === 0) return 0;
    const db = await financeDb();
    const [subs, movements, existing] = await Promise.all([
        chargeSubscriptions(actor, subscriptions),
        expenseMovements(actor, addDays(now, -LOOKBACK_DAYS), addDays(now, 3)),
        db.query<{ subscription_id: string; movement_id: string; period_start: unknown }>(
            `SELECT c.subscription_id::text AS subscription_id, c.movement_id::text AS movement_id, c.period_start
               FROM subscription_charge c JOIN subscription s ON s.id = c.subscription_id WHERE s.shelf_key = $1 LIMIT 50000`,
            actor.shelf.key
        )
    ]);
    const links = matchCharges(subs, movements, existing.map((row) => ({ subscriptionId: row.subscription_id, movementId: row.movement_id, periodStart: day(row.period_start) })));
    let added = 0;
    for (const link of links.slice(0, 2000)) {
        // A period or movement taken meanwhile is simply skipped.
        added += cents(await db.execute("INSERT INTO subscription_charge (subscription_id, movement_id, period_start) VALUES ($1::uuid, $2::uuid, $3::date) ON CONFLICT DO NOTHING", link.subscriptionId, link.movementId, link.periodStart));
    }
    return added;
}

export interface SubscriptionPeriods {
    readonly subscriptionId: string;
    readonly periods: readonly { periodStart: string; paid: boolean; movementId: string | null; movementDate: string | null; amountCents: number | null }[];
}

/** The last periods of each running subscription, paid or not. */
export async function readPeriods(actor: FinanceActor, subscriptions: readonly SubscriptionView[], now: string): Promise<SubscriptionPeriods[]> {
    const running = subscriptions.filter((one) => one.running || one.endDate);
    if (running.length === 0) return [];
    const db = await financeDb();
    const rows = await db.query<{ subscription_id: string; movement_id: string; period_start: unknown; date: unknown; amount_cents: unknown }>(
        `SELECT c.subscription_id::text AS subscription_id, c.movement_id::text AS movement_id, c.period_start, m.date, m.amount_cents
           FROM subscription_charge c JOIN subscription s ON s.id = c.subscription_id JOIN movement m ON m.id = c.movement_id
          WHERE s.shelf_key = $1 AND c.period_start >= $2::date ORDER BY c.period_start DESC LIMIT 20000`,
        actor.shelf.key,
        addDays(now, -LOOKBACK_DAYS * 2)
    );
    const bySubscription = new Map<string, typeof rows>();
    for (const row of rows) bySubscription.set(row.subscription_id, [...(bySubscription.get(row.subscription_id) ?? []), row]);
    return running.map((one) => {
        const linked = bySubscription.get(one.id) ?? [];
        const movement = new Map(linked.map((row) => [row.movement_id, row]));
        const statuses = periodStatuses(chargeSubscription(one, ""), linked.map((row) => ({ periodStart: day(row.period_start), movementId: row.movement_id })), now, SHOWN_PERIODS);
        return {
            subscriptionId: one.id,
            periods: statuses.map((status) => {
                const paid = status.movementId ? movement.get(status.movementId) : undefined;
                return { ...status, movementDate: paid ? day(paid.date) : null, amountCents: paid ? cents(paid.amount_cents) : null };
            })
        };
    });
}

/** Expenses in the same currency around a period's start that no subscription has claimed yet, closest first. */
export async function chargeCandidates(actor: FinanceActor, subscription: SubscriptionView, periodStart: string): Promise<{ id: string; date: string; concept: string; amountCents: number; likely: boolean }[]> {
    const db = await financeDb();
    const grace = graceDays(subscription.cycle);
    const rows = await db.query<{ id: string; date: unknown; concept: string; amount_cents: unknown; contact_id: string | null }>(
        `SELECT m.id::text AS id, m.date, m.concept, m.amount_cents, m.contact_id::text AS contact_id FROM movement m
          WHERE m.shelf_key = $1 AND m.type = 'expense' AND m.currency = $2 AND m.date BETWEEN $3::date AND $4::date
            AND NOT EXISTS (SELECT 1 FROM subscription_charge c WHERE c.movement_id = m.id)
          ORDER BY abs(m.date - $5::date), m.date LIMIT 30`,
        actor.shelf.key,
        subscription.currency,
        addDays(periodStart, -grace - 15),
        addDays(periodStart, 30),
        periodStart
    );
    const target = chargeSubscription(subscription, "");
    return rows.map((row) => {
        const movement: ChargeMovement = { id: row.id, date: day(row.date), type: "expense", amountCents: cents(row.amount_cents), currency: subscription.currency, concept: row.concept, conceptKey: conceptIdentityKey(row.concept), contactId: row.contact_id };
        return { id: row.id, date: movement.date, concept: row.concept, amountCents: movement.amountCents, likely: isCharge(target, movement) };
    });
}

/** Links a movement to the period of `subscription` it was charged in, by hand. */
export async function linkCharge(actor: FinanceActor, subscription: SubscriptionView, movementId: string): Promise<string> {
    const db = await financeDb();
    const [movement] = await db.query<{ date: unknown; currency: string; concept: string }>("SELECT date, currency, concept FROM movement WHERE id = $1::uuid AND shelf_key = $2 AND type = 'expense'", movementId, actor.shelf.key);
    if (!movement) throw new FinanceRefusal("errors.notFound");
    if (movement.currency.trim() !== subscription.currency) throw new FinanceRefusal("subscriptions.chargeCurrency");
    const periodStart = chargePeriod(subscription.nextBilling, subscription.cycle, day(movement.date));
    try {
        await db.execute("INSERT INTO subscription_charge (subscription_id, movement_id, period_start, source) VALUES ($1::uuid, $2::uuid, $3::date, 'manual')", subscription.id, movementId, periodStart);
    } catch (caught) {
        if (isUniqueViolation(caught)) throw new FinanceRefusal("subscriptions.chargeTaken");
        throw caught;
    }
    await logChange(actor, "charge", subscription.id, "create", `${subscription.name}: ${movement.concept}`);
    return periodStart;
}

export async function unlinkCharge(actor: FinanceActor, subscription: SubscriptionView, periodStart: string): Promise<void> {
    const db = await financeDb();
    const count = cents(await db.execute("DELETE FROM subscription_charge WHERE subscription_id = $1::uuid AND period_start = $2::date", subscription.id, periodStart));
    if (count === 0) throw new FinanceRefusal("errors.notFound");
    await logChange(actor, "charge", subscription.id, "delete", `${subscription.name}: ${periodStart}`);
}
