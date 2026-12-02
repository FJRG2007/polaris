/**
 * Payments: money still to pay or collect, paid in one or more parts (each
 * part a movement or typed by hand), gathered in groups with a month-by-month
 * projection; installment providers with the credit left and the plans
 * running on them; and contacts' payment methods, which link movements that
 * name them to the contact. Every row is the shelf's, and every write checks
 * that what it names is the shelf's too.
 *
 * Server-only.
 */

import { logChange } from "./history";
import { FinanceRefusal } from "./errors";
import { isUniqueViolation } from "./setup";
import { cents, day, financeDb } from "./db";
import type { FinanceActor } from "./access";
import { normalizeIban } from "../model/schemas";
import type { ContactMethodInput, InstallmentPlanInput, PaymentGroupInput, PendingInput, ProviderInput } from "../model/schemas";
import { daysLate, groupProjection, installmentEligibility, installmentSchedule, pendingState, type InstallmentCycle } from "../model/payments";
import type { ContactMethodView, InstallmentPlanView, PaymentGroupView, PaymentsView, PendingView, ProviderView, SettleCandidateView } from "../model/views";

const today = () => new Date().toISOString().slice(0, 10);

/** The shortest identity that is matched inside a line; shorter ones ("BOB") would link strangers. */
const MIN_IDENTITY = 6;

async function requireOwn(table: "contact" | "payment_group" | "installment_provider" | "pending_payment", id: string, shelf: string): Promise<void> {
    const db = await financeDb();
    // `table` is one of four literals above, never input.
    const [row] = await db.query<{ id: string }>(`SELECT id::text AS id FROM ${table} WHERE id = $1::uuid AND shelf_key = $2`, id, shelf);
    if (!row) throw new FinanceRefusal("errors.notFound");
}

// Reading ---------------------------------------------------------------------

export async function readPayments(actor: FinanceActor, now = today()): Promise<PaymentsView> {
    const db = await financeDb();
    const [pendingRows, stepRows, groupRows, providerRows, planRows, methodRows] = await Promise.all([
        db.query<{ id: string; direction: "in" | "out"; concept: string; amount_cents: unknown; currency: string; due_on: unknown; contact_id: string | null; contact_name: string | null; group_id: string | null; group_name: string | null; status: PendingView["status"]; note: string }>(
            `SELECT p.id::text AS id, p.direction, p.concept, p.amount_cents, p.currency, p.due_on, p.contact_id::text AS contact_id, k.name AS contact_name,
                    p.group_id::text AS group_id, g.name AS group_name, p.status, p.note
               FROM pending_payment p LEFT JOIN contact k ON k.id = p.contact_id LEFT JOIN payment_group g ON g.id = p.group_id
              WHERE p.shelf_key = $1 AND (p.status = 'open' OR p.created_at > now() - interval '120 days')
              ORDER BY p.status = 'open' DESC, p.due_on NULLS LAST, p.created_at DESC LIMIT 500`,
            actor.shelf.key
        ),
        db.query<{ id: string; pending_id: string; amount_cents: unknown; paid_on: unknown; movement_id: string | null }>(
            `SELECT s.id::text AS id, s.pending_id::text AS pending_id, s.amount_cents, s.paid_on, s.movement_id::text AS movement_id
               FROM pending_payment_step s JOIN pending_payment p ON p.id = s.pending_id
              WHERE p.shelf_key = $1 AND (p.status = 'open' OR p.created_at > now() - interval '120 days') ORDER BY s.paid_on LIMIT 5000`,
            actor.shelf.key
        ),
        db.query<{ id: string; name: string; currency: string; note: string; closed: boolean }>("SELECT id::text AS id, name, currency, note, closed FROM payment_group WHERE shelf_key = $1 ORDER BY closed, lower(name) LIMIT 200", actor.shelf.key),
        db.query<{ id: string; name: string; limit_cents: unknown; currency: string; max_installments: number | null; min_purchase_cents: unknown }>(
            "SELECT id::text AS id, name, limit_cents, currency, max_installments, min_purchase_cents FROM installment_provider WHERE shelf_key = $1 ORDER BY lower(name) LIMIT 100",
            actor.shelf.key
        ),
        db.query<{ id: string; provider_id: string; concept: string; total_cents: unknown; fee_cents: unknown; installments: number; paid_count: number; cycle: InstallmentCycle; first_due: unknown }>(
            `SELECT i.id::text AS id, i.provider_id::text AS provider_id, i.concept, i.total_cents, i.fee_cents, i.installments, i.paid_count, i.cycle, i.first_due
               FROM installment_plan i JOIN installment_provider v ON v.id = i.provider_id WHERE v.shelf_key = $1 ORDER BY i.first_due DESC LIMIT 1000`,
            actor.shelf.key
        ),
        db.query<{ id: string; contact_id: string; contact_name: string; kind: string; value: string; label: string }>(
            `SELECT p.id::text AS id, p.contact_id::text AS contact_id, k.name AS contact_name, p.kind, p.value, p.label
               FROM contact_payment_method p JOIN contact k ON k.id = p.contact_id WHERE p.shelf_key = $1 ORDER BY lower(k.name), p.kind LIMIT 500`,
            actor.shelf.key
        )
    ]);

    const stepsOf = new Map<string, PendingView["steps"][number][]>();
    for (const row of stepRows) stepsOf.set(row.pending_id, [...(stepsOf.get(row.pending_id) ?? []), { id: row.id, amountCents: cents(row.amount_cents), paidOn: day(row.paid_on), movementId: row.movement_id }]);
    const pending: PendingView[] = pendingRows.map((row) => {
        const steps = stepsOf.get(row.id) ?? [];
        const dueOn = row.due_on ? day(row.due_on) : null;
        const amount = cents(row.amount_cents);
        const state = pendingState(amount, steps, dueOn, now);
        return {
            id: row.id,
            direction: row.direction,
            concept: row.concept,
            amountCents: amount,
            currency: row.currency.trim(),
            dueOn,
            contactId: row.contact_id,
            contactName: row.contact_name ?? "",
            groupId: row.group_id,
            groupName: row.group_name ?? "",
            status: row.status,
            note: row.note,
            paidCents: state.paidCents,
            leftCents: row.status === "open" ? state.leftCents : 0,
            daysLate: row.status === "open" ? daysLate(dueOn, now) : 0,
            steps
        };
    });

    const groups: PaymentGroupView[] = groupRows.map((group) => {
        const members = pending.filter((one) => one.groupId === group.id && one.status !== "canceled" && one.currency === group.currency.trim());
        const open = members.filter((one) => one.status === "open" && one.leftCents > 0);
        const signed = (one: PendingView, value: number) => (one.direction === "in" ? value : -value);
        return {
            id: group.id,
            name: group.name,
            currency: group.currency.trim(),
            note: group.note,
            closed: group.closed,
            totalCents: members.reduce((sum, one) => sum + signed(one, one.amountCents), 0),
            paidCents: members.reduce((sum, one) => sum + signed(one, one.paidCents), 0),
            leftCents: open.reduce((sum, one) => sum + signed(one, one.leftCents), 0),
            count: members.length,
            nextDue: open.map((one) => one.dueOn).filter((due): due is string => Boolean(due)).sort()[0] ?? null,
            projection: groupProjection(open, now)
        };
    });

    const plansOf = new Map<string, InstallmentPlanView[]>();
    for (const row of planRows) {
        const plan = { totalCents: cents(row.total_cents), feeCents: cents(row.fee_cents), installments: row.installments, paidCount: row.paid_count, cycle: row.cycle, firstDue: day(row.first_due) };
        const schedule = installmentSchedule(plan);
        plansOf.set(row.provider_id, [
            ...(plansOf.get(row.provider_id) ?? []),
            { id: row.id, providerId: row.provider_id, concept: row.concept, ...plan, perInstallmentCents: schedule.perInstallmentCents, outstandingCents: schedule.outstandingCents, nextDue: schedule.nextDue }
        ]);
    }
    const providers: ProviderView[] = providerRows.map((row) => {
        const plans = plansOf.get(row.id) ?? [];
        const outstanding = plans.reduce((sum, plan) => sum + plan.outstandingCents, 0);
        const limit = row.limit_cents === null ? null : cents(row.limit_cents);
        const min = row.min_purchase_cents === null ? null : cents(row.min_purchase_cents);
        return {
            id: row.id,
            name: row.name,
            limitCents: limit,
            currency: row.currency.trim(),
            maxInstallments: row.max_installments,
            minPurchaseCents: min,
            outstandingCents: outstanding,
            availableCents: installmentEligibility({ limitCents: limit, minPurchaseCents: min, maxInstallments: row.max_installments }, outstanding, 0, 1).availableCents,
            plans
        };
    });

    const totals = new Map<string, { inCents: number; outCents: number }>();
    for (const one of pending) {
        if (one.status !== "open" || one.leftCents === 0) continue;
        const slot = totals.get(one.currency) ?? { inCents: 0, outCents: 0 };
        if (one.direction === "in") slot.inCents += one.leftCents;
        else slot.outCents += one.leftCents;
        totals.set(one.currency, slot);
    }

    const methods: ContactMethodView[] = methodRows.map((row) => ({ id: row.id, contactId: row.contact_id, contactName: row.contact_name, kind: row.kind, value: row.value, label: row.label }));
    return { pending, groups, providers, methods, totals: [...totals].map(([currency, slot]) => ({ currency, ...slot })) };
}

// Pending payments ----------------------------------------------------------

export async function savePending(actor: FinanceActor, input: PendingInput): Promise<void> {
    if (input.contactId) await requireOwn("contact", input.contactId, actor.shelf.key);
    if (input.groupId) await requireOwn("payment_group", input.groupId, actor.shelf.key);
    const db = await financeDb();
    const values = [actor.shelf.key, input.direction, input.concept, input.amountCents, input.currency, input.dueOn, input.contactId, input.groupId, input.note] as const;
    if (input.id) {
        const count = cents(
            await db.execute(
                `UPDATE pending_payment SET direction = $2, concept = $3, amount_cents = $4, currency = $5, due_on = $6::date, contact_id = $7::uuid, group_id = $8::uuid, note = $9
                  WHERE id = $10::uuid AND shelf_key = $1`,
                ...values,
                input.id
            )
        );
        if (count === 0) throw new FinanceRefusal("errors.notFound");
        await settleIfPaid(input.id);
    } else {
        await db.execute(
            "INSERT INTO pending_payment (shelf_key, direction, concept, amount_cents, currency, due_on, contact_id, group_id, note) VALUES ($1, $2, $3, $4, $5, $6::date, $7::uuid, $8::uuid, $9)",
            ...values
        );
    }
    await logChange(actor, "pending", input.id ?? null, input.id ? "update" : "create", input.concept);
}

/** Marks a pending payment settled once its parts cover it, and open again when they no longer do. */
async function settleIfPaid(pendingId: string): Promise<void> {
    const db = await financeDb();
    await db.execute(
        `UPDATE pending_payment p SET status = CASE WHEN paid.total >= p.amount_cents THEN 'settled' ELSE 'open' END,
                settled_at = CASE WHEN paid.total >= p.amount_cents THEN COALESCE(p.settled_at, now()) ELSE NULL END
           FROM (SELECT COALESCE(SUM(amount_cents), 0) AS total FROM pending_payment_step WHERE pending_id = $1::uuid) paid
          WHERE p.id = $1::uuid AND p.status <> 'canceled'`,
        pendingId
    );
}

export async function addPendingStep(actor: FinanceActor, input: { pendingId: string; amountCents: number; paidOn: string; movementId: string | null }): Promise<void> {
    await requireOwn("pending_payment", input.pendingId, actor.shelf.key);
    const db = await financeDb();
    if (input.movementId) {
        const [movement] = await db.query<{ id: string }>("SELECT id::text AS id FROM movement WHERE id = $1::uuid AND shelf_key = $2", input.movementId, actor.shelf.key);
        if (!movement) throw new FinanceRefusal("errors.notFound");
    }
    try {
        await db.execute("INSERT INTO pending_payment_step (pending_id, amount_cents, paid_on, movement_id) VALUES ($1::uuid, $2, $3::date, $4::uuid)", input.pendingId, input.amountCents, input.paidOn, input.movementId);
    } catch (caught) {
        if (isUniqueViolation(caught)) throw new FinanceRefusal("payments.movementUsed");
        throw caught;
    }
    await settleIfPaid(input.pendingId);
}

export async function removePendingStep(actor: FinanceActor, stepId: string): Promise<void> {
    const db = await financeDb();
    const [gone] = await db.query<{ pending_id: string }>(
        "DELETE FROM pending_payment_step s USING pending_payment p WHERE s.id = $1::uuid AND p.id = s.pending_id AND p.shelf_key = $2 RETURNING s.pending_id::text AS pending_id",
        stepId,
        actor.shelf.key
    );
    if (!gone) throw new FinanceRefusal("errors.notFound");
    await settleIfPaid(gone.pending_id);
}

export async function setPendingStatus(actor: FinanceActor, id: string, status: "open" | "canceled"): Promise<void> {
    const db = await financeDb();
    const count = cents(await db.execute("UPDATE pending_payment SET status = $3, settled_at = NULL WHERE id = $1::uuid AND shelf_key = $2", id, actor.shelf.key, status));
    if (count === 0) throw new FinanceRefusal("errors.notFound");
    if (status === "open") await settleIfPaid(id);
}

/**
 * Movements that may pay what is left of a pending payment: its direction
 * (an expense pays one to pay, income settles one to collect), the same
 * currency, not already used for another, from 60 days before it was due.
 * The same contact or the exact amount left is marked likely and listed first.
 */
export async function settleCandidates(actor: FinanceActor, pendingId: string, now = today()): Promise<SettleCandidateView[]> {
    const db = await financeDb();
    const [pending] = await db.query<{ direction: "in" | "out"; amount_cents: unknown; currency: string; due_on: unknown; contact_id: string | null; paid: unknown }>(
        `SELECT p.direction, p.amount_cents, p.currency, p.due_on, p.contact_id::text AS contact_id,
                (SELECT COALESCE(SUM(amount_cents), 0) FROM pending_payment_step WHERE pending_id = p.id) AS paid
           FROM pending_payment p WHERE p.id = $1::uuid AND p.shelf_key = $2`,
        pendingId,
        actor.shelf.key
    );
    if (!pending) throw new FinanceRefusal("errors.notFound");
    const left = Math.max(0, cents(pending.amount_cents) - cents(pending.paid));
    const anchor = pending.due_on ? day(pending.due_on) : now;
    const rows = await db.query<{ id: string; date: unknown; concept: string; amount_cents: unknown; contact_id: string | null }>(
        `SELECT m.id::text AS id, m.date, m.concept, m.amount_cents, m.contact_id::text AS contact_id FROM movement m
          WHERE m.shelf_key = $1 AND m.type = $2 AND m.currency = $3 AND m.date >= ($4::date - 60)
            AND NOT EXISTS (SELECT 1 FROM pending_payment_step s WHERE s.movement_id = m.id)
          ORDER BY (m.contact_id = $5::uuid) DESC NULLS LAST, abs(m.amount_cents - $6) , m.date DESC LIMIT 25`,
        actor.shelf.key,
        pending.direction === "out" ? "expense" : "income",
        pending.currency.trim(),
        anchor,
        pending.contact_id,
        left
    );
    return rows.map((row) => ({
        id: row.id,
        date: day(row.date),
        concept: row.concept,
        amountCents: cents(row.amount_cents),
        likely: (pending.contact_id !== null && row.contact_id === pending.contact_id) || cents(row.amount_cents) === left
    }));
}

// Groups, providers, plans, methods -----------------------------------------

export async function saveGroup(actor: FinanceActor, input: PaymentGroupInput): Promise<void> {
    const db = await financeDb();
    if (input.id) {
        const count = cents(await db.execute("UPDATE payment_group SET name = $3, currency = $4, note = $5, closed = $6 WHERE id = $1::uuid AND shelf_key = $2", input.id, actor.shelf.key, input.name, input.currency, input.note, input.closed));
        if (count === 0) throw new FinanceRefusal("errors.notFound");
    } else {
        await db.execute("INSERT INTO payment_group (shelf_key, name, currency, note, closed) VALUES ($1, $2, $3, $4, $5)", actor.shelf.key, input.name, input.currency, input.note, input.closed);
    }
    await logChange(actor, "payment_group", input.id ?? null, input.id ? "update" : "create", input.name);
}

export async function saveProvider(actor: FinanceActor, input: ProviderInput): Promise<void> {
    const db = await financeDb();
    const values = [actor.shelf.key, input.name, input.limitCents, input.currency, input.maxInstallments, input.minPurchaseCents] as const;
    try {
        if (input.id) {
            const count = cents(
                await db.execute("UPDATE installment_provider SET name = $2, limit_cents = $3, currency = $4, max_installments = $5, min_purchase_cents = $6 WHERE id = $7::uuid AND shelf_key = $1", ...values, input.id)
            );
            if (count === 0) throw new FinanceRefusal("errors.notFound");
        } else {
            await db.execute("INSERT INTO installment_provider (shelf_key, name, limit_cents, currency, max_installments, min_purchase_cents) VALUES ($1, $2, $3, $4, $5, $6)", ...values);
        }
    } catch (caught) {
        if (isUniqueViolation(caught)) throw new FinanceRefusal("errors.duplicateName");
        throw caught;
    }
    await logChange(actor, "provider", input.id ?? null, input.id ? "update" : "create", input.name);
}

export async function savePlan(actor: FinanceActor, input: InstallmentPlanInput): Promise<void> {
    await requireOwn("installment_provider", input.providerId, actor.shelf.key);
    const db = await financeDb();
    const values = [input.providerId, input.concept, input.totalCents, input.feeCents, input.installments, input.paidCount, input.cycle, input.firstDue] as const;
    if (input.id) {
        const count = cents(
            await db.execute(
                `UPDATE installment_plan i SET provider_id = $1::uuid, concept = $2, total_cents = $3, fee_cents = $4, installments = $5, paid_count = $6, cycle = $7, first_due = $8::date
                   FROM installment_provider v WHERE i.id = $9::uuid AND v.id = i.provider_id AND v.shelf_key = $10`,
                ...values,
                input.id,
                actor.shelf.key
            )
        );
        if (count === 0) throw new FinanceRefusal("errors.notFound");
    } else {
        await db.execute("INSERT INTO installment_plan (provider_id, concept, total_cents, fee_cents, installments, paid_count, cycle, first_due) VALUES ($1::uuid, $2, $3, $4, $5, $6, $7, $8::date)", ...values);
    }
    await logChange(actor, "installment", input.id ?? null, input.id ? "update" : "create", input.concept);
}

/** One more installment paid, never past the last. */
export async function payInstallment(actor: FinanceActor, planId: string): Promise<void> {
    const db = await financeDb();
    const count = cents(
        await db.execute(
            `UPDATE installment_plan i SET paid_count = i.paid_count + 1 FROM installment_provider v
              WHERE i.id = $1::uuid AND v.id = i.provider_id AND v.shelf_key = $2 AND i.paid_count < i.installments`,
            planId,
            actor.shelf.key
        )
    );
    if (count === 0) throw new FinanceRefusal("errors.notFound");
}

/**
 * Keeps a contact's payment method and links the movements that name it and
 * have no contact yet. Answers how many were linked.
 */
export async function saveContactMethod(actor: FinanceActor, input: ContactMethodInput): Promise<number> {
    await requireOwn("contact", input.contactId, actor.shelf.key);
    const value = input.kind === "iban" ? normalizeIban(input.value) : input.value;
    const db = await financeDb();
    try {
        await db.execute("INSERT INTO contact_payment_method (shelf_key, contact_id, kind, value, label) VALUES ($1, $2::uuid, $3, $4, $5)", actor.shelf.key, input.contactId, input.kind, value, input.label);
    } catch (caught) {
        if (isUniqueViolation(caught)) throw new FinanceRefusal("payments.methodTaken");
        throw caught;
    }
    await logChange(actor, "method", input.contactId, "create", value);
    return linkByMethods(db, actor.shelf.key, null);
}

/**
 * Links movements with no contact to the contact whose payment method their
 * line names (an IBAN, a phone, a handle), from `since` on or all of them.
 * Only identities long enough to be unambiguous are looked for.
 */
export async function linkByMethods(db: Pick<Awaited<ReturnType<typeof financeDb>>, "execute">, shelf: string, since: string | null): Promise<number> {
    return cents(
        await db.execute(
            `UPDATE movement m SET contact_id = p.contact_id, updated_at = now()
               FROM contact_payment_method p
              WHERE m.shelf_key = $1 AND p.shelf_key = $1 AND m.contact_id IS NULL AND ($2::date IS NULL OR m.date >= $2::date)
                AND length(regexp_replace(upper(p.value), '[\\s-]', '', 'g')) >= ${MIN_IDENTITY}
                AND (strpos(regexp_replace(upper(m.concept || ' ' || m.counterparty || ' ' || m.reference), '[\\s-]', '', 'g'), regexp_replace(upper(p.value), '[\\s-]', '', 'g')) > 0)`,
            shelf,
            since
        )
    );
}

export async function removePaymentItem(actor: FinanceActor, kind: "pending" | "group" | "provider" | "plan" | "method", id: string): Promise<void> {
    const db = await financeDb();
    const statements = {
        pending: "DELETE FROM pending_payment WHERE id = $1::uuid AND shelf_key = $2 RETURNING concept AS name",
        group: "DELETE FROM payment_group WHERE id = $1::uuid AND shelf_key = $2 RETURNING name",
        provider: "DELETE FROM installment_provider WHERE id = $1::uuid AND shelf_key = $2 RETURNING name",
        plan: "DELETE FROM installment_plan i USING installment_provider v WHERE i.id = $1::uuid AND v.id = i.provider_id AND v.shelf_key = $2 RETURNING i.concept AS name",
        method: "DELETE FROM contact_payment_method WHERE id = $1::uuid AND shelf_key = $2 RETURNING value AS name"
    } as const;
    const [gone] = await db.query<{ name: string }>(statements[kind], id, actor.shelf.key);
    if (!gone) throw new FinanceRefusal("errors.notFound");
    const entity = ({ pending: "pending", group: "payment_group", provider: "provider", plan: "installment", method: "method" } as const)[kind];
    await logChange(actor, entity, id, "delete", gone.name);
}
