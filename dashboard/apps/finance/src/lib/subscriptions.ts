/**
 * Subscriptions and recurring movements on a shelf. A subscription keeps the
 * history of its arrangements (a free trial, a share, a pause) so its cost and
 * its savings are true for every period; changing the arrangement closes the
 * open one on the day the new one starts. Recurring patterns are found again
 * from the last 400 days of movements after every import or sync that added
 * something, and when the person asks; a pattern the
 * person dismissed stays dismissed, and one turned into a subscription points
 * at it.
 *
 * Server-only.
 */

import { logChange, nameOf } from "./history";
import { FinanceRefusal } from "./errors";
import { linkCharges, readPeriods } from "./charges";
import { cents, day, financeDb } from "./db";
import type { FinanceActor } from "./access";
import { detectRecurring } from "../model/recurring";
import { duplicatePatterns } from "../model/payments";
import { conceptIdentityKey } from "../model/concept";
import { addDays, nextOccurrence, type Cycle } from "../model/cycle";
import type { ArrangementInput, SubscriptionInput } from "../model/schemas";
import type { ArrangementView, RecurringView, SubscriptionView, SubscriptionsPageView } from "../model/views";
import { computeSavings, effectiveMonthly, effectivePerCharge, isRunning, type ArrangementLike, type SubscriptionState } from "../model/subscriptions";

const today = () => new Date().toISOString().slice(0, 10);

interface SubscriptionRow {
    id: string;
    name: string;
    price_cents: unknown;
    currency: string;
    cycle: Cycle;
    next_billing: unknown;
    start_date: unknown;
    end_date: unknown;
    state: SubscriptionState;
    account_id: string | null;
    category_id: string | null;
    contact_id: string | null;
    note: string;
}

interface ArrangementRow {
    id: string;
    subscription_id: string;
    from_date: unknown;
    to_date: unknown;
    state: SubscriptionState;
    actual_price_cents: unknown;
    shared_percent: number | null;
    contact_name: string | null;
}

export async function listSubscriptions(actor: FinanceActor, now = today()): Promise<SubscriptionView[]> {
    const db = await financeDb();
    const [rows, arrangementRows] = await Promise.all([
        db.query<SubscriptionRow>(
            `SELECT id::text AS id, name, price_cents, currency, cycle, next_billing, start_date, end_date, state,
                    account_id::text AS account_id, category_id::text AS category_id, contact_id::text AS contact_id, note
               FROM subscription WHERE shelf_key = $1 ORDER BY name LIMIT 1000`,
            actor.shelf.key
        ),
        db.query<ArrangementRow>(
            `SELECT a.id::text AS id, a.subscription_id::text AS subscription_id, a.from_date, a.to_date, a.state, a.actual_price_cents, a.shared_percent, c.name AS contact_name
               FROM subscription_arrangement a JOIN subscription s ON s.id = a.subscription_id LEFT JOIN contact c ON c.id = a.shared_contact_id
              WHERE s.shelf_key = $1 ORDER BY a.from_date LIMIT 20000`,
            actor.shelf.key
        )
    ]);
    const bySubscription = new Map<string, ArrangementView[]>();
    for (const row of arrangementRows) {
        const view: ArrangementView = {
            id: row.id,
            fromDate: day(row.from_date),
            toDate: row.to_date ? day(row.to_date) : null,
            state: row.state,
            actualPriceCents: row.actual_price_cents === null ? null : cents(row.actual_price_cents),
            sharedPercent: row.shared_percent,
            sharedContactName: row.contact_name ?? ""
        };
        bySubscription.set(row.subscription_id, [...(bySubscription.get(row.subscription_id) ?? []), view]);
    }
    return rows.map((row) => {
        const priceCents = cents(row.price_cents);
        const arrangements = bySubscription.get(row.id) ?? [];
        const endDate = row.end_date ? day(row.end_date) : null;
        const running = isRunning(row.state, endDate, now);
        const saved = computeSavings({ startDate: day(row.start_date), today: now, cycle: row.cycle, priceCents, arrangements: arrangements as readonly ArrangementLike[] });
        return {
            id: row.id,
            name: row.name,
            priceCents,
            currency: row.currency.trim(),
            cycle: row.cycle,
            nextBilling: nextOccurrence(day(row.next_billing), row.cycle, now),
            startDate: day(row.start_date),
            endDate,
            state: row.state,
            running,
            accountId: row.account_id,
            categoryId: row.category_id,
            contactId: row.contact_id,
            note: row.note,
            effectiveCents: running ? effectivePerCharge(priceCents, arrangements, now) : 0,
            effectiveMonthlyCents: running ? effectiveMonthly(priceCents, row.cycle, arrangements, now) : 0,
            savedCents: saved.savedCents,
            arrangements
        };
    });
}

async function requireOwn(actor: FinanceActor, ids: { accountId: string | null; categoryId: string | null; contactId: string | null }): Promise<void> {
    const db = await financeDb();
    const [row] = await db.query<{ missing: unknown }>(
        `SELECT (CASE WHEN $2::uuid IS NULL OR EXISTS (SELECT 1 FROM account WHERE id = $2::uuid AND shelf_key = $1) THEN 0 ELSE 1 END)
              + (CASE WHEN $3::uuid IS NULL OR EXISTS (SELECT 1 FROM category WHERE id = $3::uuid AND shelf_key = $1) THEN 0 ELSE 1 END)
              + (CASE WHEN $4::uuid IS NULL OR EXISTS (SELECT 1 FROM contact WHERE id = $4::uuid AND shelf_key = $1) THEN 0 ELSE 1 END) AS missing`,
        actor.shelf.key,
        ids.accountId,
        ids.categoryId,
        ids.contactId
    );
    if (cents(row?.missing) > 0) throw new FinanceRefusal("errors.notFound");
}

async function writeSaveSubscription(actor: FinanceActor, input: SubscriptionInput): Promise<string> {
    await requireOwn(actor, input);
    const db = await financeDb();
    const values = [
        actor.shelf.key,
        input.name,
        input.priceCents,
        input.currency,
        input.cycle,
        input.nextBilling,
        input.startDate ?? input.nextBilling,
        input.endDate,
        input.accountId,
        input.categoryId,
        input.contactId,
        input.note,
        conceptIdentityKey(input.name)
    ] as const;
    const [row] = input.id
        ? await db.query<{ id: string }>(
              `UPDATE subscription SET name = $2, price_cents = $3, currency = $4, cycle = $5, next_billing = $6::date, start_date = $7::date, end_date = $8::date,
                      account_id = $9::uuid, category_id = $10::uuid, contact_id = $11::uuid, note = $12, updated_at = now()
                WHERE id = $14::uuid AND shelf_key = $1 RETURNING id::text AS id`,
              ...values,
              input.id
          )
        : await db.query<{ id: string }>(
              `INSERT INTO subscription (shelf_key, name, price_cents, currency, cycle, next_billing, start_date, end_date, account_id, category_id, contact_id, note, concept_key, created_by)
               VALUES ($1, $2, $3, $4, $5, $6::date, $7::date, $8::date, $9::uuid, $10::uuid, $11::uuid, $12, $13, $14::uuid) RETURNING id::text AS id`,
              ...values,
              actor.user.id
          );
    if (!row) throw new FinanceRefusal("errors.notFound");
    return row.id;
}

async function writeRemoveSubscription(actor: FinanceActor, id: string): Promise<void> {
    const db = await financeDb();
    if (cents(await db.execute("DELETE FROM subscription WHERE id = $1::uuid AND shelf_key = $2", id, actor.shelf.key)) === 0) throw new FinanceRefusal("errors.notFound");
}

/** From `fromDate` on the subscription is in a new arrangement; later ones it overlapped are replaced. */
export async function changeArrangement(actor: FinanceActor, input: ArrangementInput): Promise<void> {
    if (input.sharedContactId) await requireOwn(actor, { accountId: null, categoryId: null, contactId: input.sharedContactId });
    const db = await financeDb();
    await db.transaction(async (tx) => {
        const [owned] = await tx.query<{ id: string }>("SELECT id::text AS id FROM subscription WHERE id = $1::uuid AND shelf_key = $2 FOR UPDATE", input.subscriptionId, actor.shelf.key);
        if (!owned) throw new FinanceRefusal("errors.notFound");
        await tx.execute("DELETE FROM subscription_arrangement WHERE subscription_id = $1::uuid AND from_date >= $2::date", input.subscriptionId, input.fromDate);
        await tx.execute("UPDATE subscription_arrangement SET to_date = $2::date WHERE subscription_id = $1::uuid AND (to_date IS NULL OR to_date > $2::date)", input.subscriptionId, input.fromDate);
        await tx.execute(
            `INSERT INTO subscription_arrangement (subscription_id, from_date, state, actual_price_cents, shared_percent, shared_contact_id)
             VALUES ($1::uuid, $2::date, $3, $4, $5, $6::uuid)`,
            input.subscriptionId,
            input.fromDate,
            input.state,
            input.state === "reduced_price" ? input.actualPriceCents : null,
            input.state === "shared" ? input.sharedPercent : null,
            input.state === "shared" ? input.sharedContactId : null
        );
        // The subscription's own state is the arrangement in force today.
        await tx.execute(
            `UPDATE subscription s SET state = COALESCE((SELECT a.state FROM subscription_arrangement a WHERE a.subscription_id = s.id AND a.from_date <= CURRENT_DATE
                                                        AND (a.to_date IS NULL OR a.to_date > CURRENT_DATE) ORDER BY a.from_date DESC LIMIT 1), 'normal'), updated_at = now()
              WHERE s.id = $1::uuid`,
            input.subscriptionId
        );
    });
}

interface PatternRow {
    id: string;
    concept: string;
    type: "income" | "expense";
    currency: string;
    cycle: Cycle;
    average_cents: unknown;
    occurrences: number;
    last_date: unknown;
    next_expected: unknown;
    confidence: number;
    day_start: number | null;
    day_end: number | null;
    status: RecurringView["status"];
    subscription_id: string | null;
    business_day: RecurringView["businessDay"];
    pass_through: boolean;
}

/** Finds the shelf's recurring movements again and keeps what the person decided about each. */
export async function refreshRecurring(actor: FinanceActor, now = today()): Promise<void> {
    const db = await financeDb();
    const legs = await db.query<{ date: unknown; type: "income" | "expense" | "transfer"; amount_cents: unknown; currency: string; concept: string; refunded: boolean }>(
        `SELECT date, type, amount_cents, currency, concept, refunded FROM movement
          WHERE shelf_key = $1 AND type <> 'transfer' AND refunded = false AND date >= $2::date
          ORDER BY date LIMIT 50000`,
        actor.shelf.key,
        addDays(now, -400)
    );
    const findings = detectRecurring(
        legs.map((leg) => ({ date: day(leg.date), type: leg.type, amountCents: cents(leg.amount_cents), currency: leg.currency.trim(), concept: leg.concept, refunded: leg.refunded })),
        now
    );
    for (const found of findings.slice(0, 500)) {
        await db.execute(
            `INSERT INTO recurring_pattern (shelf_key, concept_key, concept, type, currency, cycle, average_cents, occurrences, last_date, next_expected, confidence, day_start, day_end)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::date, $10::date, $11, $12, $13)
             ON CONFLICT (shelf_key, type, currency, concept_key) DO UPDATE SET concept = EXCLUDED.concept, cycle = EXCLUDED.cycle, average_cents = EXCLUDED.average_cents,
                 occurrences = EXCLUDED.occurrences, last_date = EXCLUDED.last_date, next_expected = EXCLUDED.next_expected, confidence = EXCLUDED.confidence,
                 day_start = EXCLUDED.day_start, day_end = EXCLUDED.day_end, updated_at = now()`,
            actor.shelf.key,
            found.conceptKey,
            found.concept,
            found.type,
            found.currency,
            found.cycle,
            found.averageCents,
            found.occurrences,
            found.lastDate,
            found.nextExpected,
            found.confidence,
            found.dayStart,
            found.dayEnd
        );
    }
    // The same movements pay subscription periods; a failure here must not lose the patterns found.
    await linkCharges(actor, await listSubscriptions(actor, now), now).catch((caught: unknown) => console.error("polaris: finance could not link subscription charges:", caught));
}

export async function listRecurring(actor: FinanceActor): Promise<RecurringView[]> {
    const db = await financeDb();
    const rows = await db.query<PatternRow>(
        `SELECT id::text AS id, concept, type, currency, cycle, average_cents, occurrences, last_date, next_expected, confidence, day_start, day_end, status, subscription_id::text AS subscription_id,
                business_day, pass_through
           FROM recurring_pattern WHERE shelf_key = $1 AND status <> 'dismissed' ORDER BY status DESC, confidence DESC LIMIT 500`,
        actor.shelf.key
    );
    const duplicates = new Map(
        duplicatePatterns(rows.map((row) => ({ id: row.id, concept: row.concept, type: row.type, currency: row.currency.trim(), cycle: row.cycle, averageCents: cents(row.average_cents) }))).map((pair) => [pair.id, pair.duplicateOf])
    );
    return rows.map((row) => ({
        id: row.id,
        concept: row.concept,
        type: row.type,
        currency: row.currency.trim(),
        cycle: row.cycle,
        averageCents: cents(row.average_cents),
        occurrences: row.occurrences,
        lastDate: day(row.last_date),
        nextExpected: day(row.next_expected),
        confidence: Number(row.confidence),
        dayStart: row.day_start,
        dayEnd: row.day_end,
        status: row.status,
        subscriptionId: row.subscription_id,
        businessDay: row.business_day ?? "none",
        passThrough: row.pass_through ?? false,
        duplicateOf: duplicates.get(row.id) ?? null
    }));
}

/** Confirm a pattern, dismiss it, or make it a subscription (an expense only). */
export async function decideRecurring(actor: FinanceActor, id: string, decision: "confirm" | "dismiss" | "subscribe"): Promise<void> {
    const db = await financeDb();
    const [pattern] = await db.query<PatternRow & { concept_key: string }>(
        `SELECT id::text AS id, concept, concept_key, type, currency, cycle, average_cents, next_expected, last_date, subscription_id::text AS subscription_id
           FROM recurring_pattern WHERE id = $1::uuid AND shelf_key = $2`,
        id,
        actor.shelf.key
    );
    if (!pattern) throw new FinanceRefusal("errors.notFound");
    if (decision !== "subscribe") {
        await db.execute("UPDATE recurring_pattern SET status = $3, updated_at = now() WHERE id = $1::uuid AND shelf_key = $2", id, actor.shelf.key, decision === "confirm" ? "confirmed" : "dismissed");
        return;
    }
    if (pattern.type !== "expense") throw new FinanceRefusal("recurring.onlyExpenses");
    if (pattern.subscription_id) return;
    await db.transaction(async (tx) => {
        const [made] = await tx.query<{ id: string }>(
            `INSERT INTO subscription (shelf_key, name, price_cents, currency, cycle, next_billing, start_date, concept_key, created_by)
             VALUES ($1, $2, $3, $4, $5, $6::date, $7::date, $8, $9::uuid) RETURNING id::text AS id`,
            actor.shelf.key,
            pattern.concept.slice(0, 120),
            cents(pattern.average_cents),
            pattern.currency.trim(),
            pattern.cycle,
            day(pattern.next_expected),
            day(pattern.last_date),
            pattern.concept_key,
            actor.user.id
        );
        await tx.execute("UPDATE recurring_pattern SET status = 'confirmed', subscription_id = $3::uuid, updated_at = now() WHERE id = $1::uuid AND shelf_key = $2", id, actor.shelf.key, made!.id);
    });
}

export async function readSubscriptionsPage(actor: FinanceActor): Promise<SubscriptionsPageView> {
    const now = today();
    const [subscriptions, recurring] = await Promise.all([listSubscriptions(actor, now), listRecurring(actor)]);
    const periods = await readPeriods(actor, subscriptions, now);
    const monthly = new Map<string, number>();
    for (const one of subscriptions) if (one.running) monthly.set(one.currency, (monthly.get(one.currency) ?? 0) + one.effectiveMonthlyCents);
    return {
        subscriptions,
        recurring: recurring.filter((pattern) => !pattern.subscriptionId),
        monthly: [...monthly].map(([currency, total]) => ({ currency, cents: total })),
        periods
    };
}

export async function saveSubscription(actor: FinanceActor, input: SubscriptionInput): Promise<string> {
    const result = await writeSaveSubscription(actor, input);
    await logChange(actor, "subscription", result, input.id ? "update" : "create", input.name);
    return result;
}

export async function removeSubscription(actor: FinanceActor, id: string): Promise<void> {
    const name = await nameOf("subscription", id, actor.shelf.key);
    const result = await writeRemoveSubscription(actor, id);
    await logChange(actor, "subscription", id, "delete", name);
    return result;
}

/** How a recurring movement's schedule treats a weekend, and whether it only passes through the account. */
export async function setRecurringOptions(actor: FinanceActor, input: { id: string; businessDay: RecurringView["businessDay"]; passThrough: boolean }): Promise<void> {
    const db = await financeDb();
    const [row] = await db.query<{ concept: string }>(
        "UPDATE recurring_pattern SET business_day = $3, pass_through = $4, updated_at = now() WHERE id = $1::uuid AND shelf_key = $2 RETURNING concept",
        input.id,
        actor.shelf.key,
        input.businessDay,
        input.passThrough
    );
    if (!row) throw new FinanceRefusal("errors.notFound");
    await logChange(actor, "recurring", input.id, "update", row.concept);
}
