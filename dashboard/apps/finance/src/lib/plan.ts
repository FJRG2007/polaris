/**
 * Budgets, debts and savings goals on a shelf, and the insights drawn from
 * the whole book: net worth, the forecast of the next 90 days, what is safe to
 * spend this month and the health score. Every figure is in one currency (the
 * shelf's own); accounts in another are named, never converted or summed.
 *
 * Server-only.
 */

import { logChange, nameOf } from "./history";
import { FinanceRefusal } from "./errors";
import { SIGNED_CENTS } from "./accounts";
import { cents, day, financeDb } from "./db";
import type { FinanceActor } from "./access";
import { computeHealth } from "../model/health";
import { shelfSettings, isUniqueViolation } from "./setup";
import { addDays, occurrencesBetween } from "../model/cycle";
import type { DebtInput, GoalInput } from "../model/schemas";
import { listRecurring, listSubscriptions } from "./subscriptions";
import { listGroupBudgets, listVentures, listWishes, readExceptions } from "./extras";
import { applyExceptions } from "../model/exceptions";
import { businessDay } from "../model/payments";
import type { BudgetView, DebtView, GoalView, InsightsView, PlanView } from "../model/views";
import { amortize, budgetUse, forecastBalance, goalProgress, monthEnd, type ScheduledFlow } from "../model/plan";

const today = () => new Date().toISOString().slice(0, 10);
const FORECAST_DAYS = 90;

async function requireRow(table: "category" | "debt" | "savings_goal" | "contact", id: string | null, shelf: string): Promise<void> {
    if (!id) return;
    const db = await financeDb();
    // `table` is one of four literals above, never input.
    const [row] = await db.query<{ id: string }>(`SELECT id::text AS id FROM ${table} WHERE id = $1::uuid AND shelf_key = $2`, id, shelf);
    if (!row) throw new FinanceRefusal("errors.notFound");
}

export async function readPlan(actor: FinanceActor, now = today()): Promise<PlanView> {
    const db = await financeDb();
    const from = `${now.slice(0, 8)}01`;
    const [budgets, debts, goals, groups, wishes, ventures] = await Promise.all([
        db.query<{ id: string; category_id: string; name: string; limit_cents: unknown; currency: string; spent: unknown }>(
            `SELECT b.id::text AS id, b.category_id::text AS category_id, c.name, b.limit_cents, b.currency,
                    COALESCE((SELECT SUM(m.amount_cents) FROM movement m WHERE m.shelf_key = b.shelf_key AND m.category_id = b.category_id AND m.currency = b.currency
                               AND m.type = 'expense' AND m.refunded = false AND m.date BETWEEN $2::date AND $3::date), 0) AS spent
               FROM budget b JOIN category c ON c.id = b.category_id WHERE b.shelf_key = $1 ORDER BY c.name LIMIT 500`,
            actor.shelf.key,
            from,
            now
        ),
        db.query<{ id: string; name: string; direction: "owe" | "owed"; kind: DebtView["kind"]; principal_cents: unknown; currency: string; annual_rate_bps: number; monthly_payment_cents: unknown; start_date: unknown; closed: boolean; contact_name: string | null; paid: unknown }>(
            `SELECT d.id::text AS id, d.name, d.direction, d.kind, d.principal_cents, d.currency, d.annual_rate_bps, d.monthly_payment_cents, d.start_date, d.closed, k.name AS contact_name,
                    COALESCE((SELECT SUM(p.amount_cents) FROM debt_payment p WHERE p.debt_id = d.id), 0) AS paid
               FROM debt d LEFT JOIN contact k ON k.id = d.contact_id WHERE d.shelf_key = $1 ORDER BY d.closed, d.name LIMIT 500`,
            actor.shelf.key
        ),
        db.query<{ id: string; name: string; target_cents: unknown; currency: string; deadline: unknown; reserved: boolean; saved: unknown }>(
            `SELECT g.id::text AS id, g.name, g.target_cents, g.currency, g.deadline, g.reserved,
                    COALESCE((SELECT SUM(c.amount_cents) FROM savings_contribution c WHERE c.goal_id = g.id), 0) AS saved
               FROM savings_goal g WHERE g.shelf_key = $1 AND g.archived = false ORDER BY g.name LIMIT 500`,
            actor.shelf.key
        ),
        listGroupBudgets(actor, now),
        listWishes(actor),
        listVentures(actor)
    ]);
    return {
        groups,
        wishes,
        ventures,
        budgets: budgets.map((row): BudgetView => {
            const limit = cents(row.limit_cents);
            const spent = cents(row.spent);
            const use = budgetUse(limit, spent);
            return { id: row.id, categoryId: row.category_id, categoryName: row.name, limitCents: limit, currency: row.currency.trim(), spentCents: spent, percent: use.percent, status: use.status };
        }),
        debts: debts.map((row): DebtView => {
            const principal = cents(row.principal_cents);
            const paid = cents(row.paid);
            const remaining = Math.max(0, principal - paid);
            const payment = cents(row.monthly_payment_cents);
            const plan = payment > 0 ? amortize(remaining, row.annual_rate_bps, payment, now) : { months: null, totalInterestCents: 0, payoffDate: null };
            return {
                id: row.id,
                name: row.name,
                direction: row.direction,
                kind: row.kind,
                principalCents: principal,
                currency: row.currency.trim(),
                annualRateBps: row.annual_rate_bps,
                monthlyPaymentCents: payment,
                startDate: day(row.start_date),
                paidCents: paid,
                remainingCents: remaining,
                payoffDate: remaining === 0 ? null : plan.payoffDate,
                monthsLeft: remaining === 0 ? 0 : plan.months,
                interestLeftCents: plan.totalInterestCents,
                contactName: row.contact_name ?? "",
                closed: row.closed || remaining === 0
            };
        }),
        goals: goals.map((row): GoalView => {
            const target = cents(row.target_cents);
            const saved = cents(row.saved);
            const deadline = row.deadline ? day(row.deadline) : null;
            const progress = goalProgress(target, saved, deadline, now);
            return { id: row.id, name: row.name, targetCents: target, currency: row.currency.trim(), deadline, savedCents: saved, percent: progress.percent, monthlyNeededCents: progress.monthlyNeededCents, late: progress.late, reserved: row.reserved };
        })
    };
}

async function writeSaveBudget(actor: FinanceActor, input: { id?: string; categoryId: string; limitCents: number; currency: string }): Promise<void> {
    await requireRow("category", input.categoryId, actor.shelf.key);
    const db = await financeDb();
    try {
        if (input.id) {
            const count = cents(await db.execute("UPDATE budget SET category_id = $3::uuid, limit_cents = $4, currency = $5 WHERE id = $1::uuid AND shelf_key = $2", input.id, actor.shelf.key, input.categoryId, input.limitCents, input.currency));
            if (count === 0) throw new FinanceRefusal("errors.notFound");
        } else {
            await db.execute("INSERT INTO budget (shelf_key, category_id, limit_cents, currency) VALUES ($1, $2::uuid, $3, $4)", actor.shelf.key, input.categoryId, input.limitCents, input.currency);
        }
    } catch (caught) {
        if (isUniqueViolation(caught)) throw new FinanceRefusal("plan.budgetExists");
        throw caught;
    }
}

async function writeSaveDebt(actor: FinanceActor, input: DebtInput): Promise<void> {
    await requireRow("contact", input.contactId, actor.shelf.key);
    const db = await financeDb();
    const values = [actor.shelf.key, input.name, input.direction, input.kind, input.principalCents, input.currency, input.annualRateBps, input.monthlyPaymentCents, input.startDate, input.contactId, input.note] as const;
    if (input.id) {
        const count = cents(
            await db.execute(
                `UPDATE debt SET name = $2, direction = $3, kind = $4, principal_cents = $5, currency = $6, annual_rate_bps = $7, monthly_payment_cents = $8, start_date = $9::date, contact_id = $10::uuid, note = $11
                  WHERE id = $12::uuid AND shelf_key = $1`,
                ...values,
                input.id
            )
        );
        if (count === 0) throw new FinanceRefusal("errors.notFound");
    } else {
        await db.execute(
            `INSERT INTO debt (shelf_key, name, direction, kind, principal_cents, currency, annual_rate_bps, monthly_payment_cents, start_date, contact_id, note)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::date, $10::uuid, $11)`,
            ...values
        );
    }
}

export async function addDebtPayment(actor: FinanceActor, input: { debtId: string; amountCents: number; date: string }): Promise<void> {
    await requireRow("debt", input.debtId, actor.shelf.key);
    const db = await financeDb();
    await db.execute("INSERT INTO debt_payment (debt_id, amount_cents, date) VALUES ($1::uuid, $2, $3::date)", input.debtId, input.amountCents, input.date);
}

async function writeSaveGoal(actor: FinanceActor, input: GoalInput): Promise<void> {
    const db = await financeDb();
    if (input.id) {
        const count = cents(
            await db.execute(
                "UPDATE savings_goal SET name = $3, target_cents = $4, currency = $5, deadline = $6::date, reserved = $7 WHERE id = $1::uuid AND shelf_key = $2",
                input.id,
                actor.shelf.key,
                input.name,
                input.targetCents,
                input.currency,
                input.deadline,
                input.reserved
            )
        );
        if (count === 0) throw new FinanceRefusal("errors.notFound");
    } else {
        await db.execute("INSERT INTO savings_goal (shelf_key, name, target_cents, currency, deadline, reserved) VALUES ($1, $2, $3, $4, $5::date, $6)", actor.shelf.key, input.name, input.targetCents, input.currency, input.deadline, input.reserved);
    }
}

export async function addContribution(actor: FinanceActor, input: { goalId: string; amountCents: number; date: string }): Promise<void> {
    await requireRow("savings_goal", input.goalId, actor.shelf.key);
    const db = await financeDb();
    await db.execute("INSERT INTO savings_contribution (goal_id, amount_cents, date) VALUES ($1::uuid, $2, $3::date)", input.goalId, input.amountCents, input.date);
}

/** Removes one of the shelf's budgets, debts or goals (its payments and contributions go with it). */
async function writeRemovePlanItem(actor: FinanceActor, kind: "budget" | "debt" | "goal", id: string): Promise<void> {
    const db = await financeDb();
    const table = kind === "budget" ? "budget" : kind === "debt" ? "debt" : "savings_goal";
    if (cents(await db.execute(`DELETE FROM ${table} WHERE id = $1::uuid AND shelf_key = $2`, id, actor.shelf.key)) === 0) throw new FinanceRefusal("errors.notFound");
}

interface ScheduleInputs {
    readonly currency: string;
    readonly now: string;
    readonly horizon: string;
    readonly subscriptions: Awaited<ReturnType<typeof listSubscriptions>>;
    readonly recurring: Awaited<ReturnType<typeof listRecurring>>;
    readonly exceptions: Awaited<ReturnType<typeof readExceptions>>;
    readonly debts: readonly DebtView[];
}

/** What is scheduled from `now` to `horizon` in `currency`: running subscriptions at their effective cost, confirmed recurring movements with their exceptions, debt payments. */
function buildSchedule({ currency, now, horizon, subscriptions, recurring, exceptions, debts }: ScheduleInputs): ScheduledFlow[] {
    const scheduled: ScheduledFlow[] = [];
    for (const one of subscriptions) {
        if (!one.running || one.currency !== currency || one.effectiveCents === 0) continue;
        for (const date of occurrencesBetween(one.nextBilling, one.cycle, now, one.endDate && one.endDate < horizon ? one.endDate : horizon)) scheduled.push({ date, cents: -one.effectiveCents, label: one.name, sourceId: `subscription-${one.id}` });
    }
    for (const pattern of recurring) {
        // Money that only passes through the account comes back out: it is left out of what is coming.
        if (pattern.status !== "confirmed" || pattern.subscriptionId || pattern.currency !== currency || pattern.passThrough) continue;
        // Looked for from a month back, so an occurrence moved forward into the window still counts.
        const dates = occurrencesBetween(pattern.nextExpected, pattern.cycle, addDays(now, -31), horizon);
        for (const one of applyExceptions(dates, pattern.type === "income" ? pattern.averageCents : -pattern.averageCents, exceptions.get(pattern.id) ?? [], now, horizon)) {
            // A moved occurrence keeps the day it was moved to; a scheduled one leaves the weekend if the pattern says so.
            const date = one.exception === "move" ? one.date : businessDay(one.date, pattern.businessDay);
            // Only a day the weekend rule moved is held to the window again; the rest is as it always was.
            if (date !== one.date && (date < now || date > horizon)) continue;
            scheduled.push({ date, cents: one.cents, label: pattern.concept, patternId: pattern.id, scheduled: one.scheduled, exception: one.exception, sourceId: `recurring-${pattern.id}` });
        }
    }
    for (const debt of debts) {
        if (debt.monthlyPaymentCents <= 0) continue;
        const left = Math.ceil(debt.remainingCents / debt.monthlyPaymentCents);
        const anchor = debt.startDate;
        for (const date of occurrencesBetween(anchor, "monthly", now, horizon, left)) scheduled.push({ date, cents: debt.direction === "owe" ? -debt.monthlyPaymentCents : debt.monthlyPaymentCents, label: debt.name, sourceId: `debt-${debt.id}` });
    }
    return scheduled;
}

export async function readInsights(actor: FinanceActor, now = today()): Promise<InsightsView> {
    const db = await financeDb();
    const settings = await shelfSettings(actor);
    const currency = settings.currency.trim();
    const since = `${addDays(`${now.slice(0, 8)}01`, -90).slice(0, 8)}01`;
    const [balances, flows, plan, subscriptions, recurring, exceptions] = await Promise.all([
        db.query<{ currency: string; cents: unknown }>(
            `SELECT a.currency, SUM(a.opening_balance_cents + COALESCE((SELECT SUM(${SIGNED_CENTS}) FROM movement m WHERE m.account_id = a.id AND m.excluded_from_balance = false), 0)) AS cents
               FROM account a WHERE a.shelf_key = $1 AND a.archived = false AND a.kind <> 'loan' GROUP BY a.currency`,
            actor.shelf.key
        ),
        db.query<{ income: unknown; expense: unknown }>(
            `SELECT SUM(amount_cents) FILTER (WHERE type = 'income') AS income, SUM(amount_cents) FILTER (WHERE type = 'expense') AS expense
               FROM movement WHERE shelf_key = $1 AND currency = $2 AND refunded = false AND excluded_from_balance = false AND date >= $3::date AND date < $4::date`,
            actor.shelf.key,
            currency,
            since,
            `${now.slice(0, 8)}01`
        ),
        readPlan(actor, now),
        listSubscriptions(actor, now),
        listRecurring(actor),
        readExceptions(actor)
    ]);
    const balance = cents(balances.find((row) => row.currency.trim() === currency)?.cents);
    const income = Math.round(cents(flows[0]?.income) / 3);
    const expense = Math.round(cents(flows[0]?.expense) / 3);
    const debts = plan.debts.filter((debt) => !debt.closed && debt.currency === currency);
    const owed = debts.filter((debt) => debt.direction === "owe").reduce((sum, debt) => sum + debt.remainingCents, 0);
    const owedToYou = debts.filter((debt) => debt.direction === "owed").reduce((sum, debt) => sum + debt.remainingCents, 0);
    const reserved = plan.goals.filter((goal) => goal.reserved && goal.currency === currency).reduce((sum, goal) => sum + Math.max(0, goal.savedCents), 0);

    const scheduled = buildSchedule({ currency, now, horizon: addDays(now, FORECAST_DAYS), subscriptions, recurring, exceptions, debts });
    const forecast = forecastBalance(balance, scheduled, now, FORECAST_DAYS);
    const end = monthEnd(now);
    const atMonthEnd = forecast.days.find((one) => one.date === end) ?? forecast.end;
    const committed = scheduled.filter((flow) => flow.date <= end && flow.cents < 0).reduce((sum, flow) => sum - flow.cents, 0);
    const debtPayments = debts.filter((debt) => debt.direction === "owe").reduce((sum, debt) => sum + debt.monthlyPaymentCents, 0);
    const health = computeHealth({
        balanceCents: balance - reserved,
        reserveFloorCents: reserved,
        avgMonthlyIncomeCents: income,
        avgMonthlyExpenseCents: expense,
        projectedMonthEndCents: atMonthEnd.balanceCents,
        projectedMonthEndDate: atMonthEnd.date,
        debtToIncome: income > 0 ? (debtPayments / income) * 100 : null,
        split: null
    });
    return {
        currency,
        otherCurrencies: balances.map((row) => row.currency.trim()).filter((code) => code !== currency),
        balanceCents: balance,
        netWorthCents: balance - owed + owedToYou,
        owedCents: owed,
        owedToYouCents: owedToYou,
        avgMonthlyIncomeCents: income,
        avgMonthlyExpenseCents: expense,
        safeToSpendCents: balance - committed - reserved,
        forecast: { days: forecast.days.filter((_, index) => index % 3 === 0 || index === forecast.days.length - 1), lowest: forecast.lowest, monthEnd: atMonthEnd },
        upcoming: scheduled.filter((flow) => flow.date <= addDays(now, 30)).sort((a, b) => a.date.localeCompare(b.date)).slice(0, 20),
        skipped: recurring
            .filter((pattern) => pattern.status === "confirmed" && !pattern.subscriptionId && pattern.currency === currency)
            .flatMap((pattern) => (exceptions.get(pattern.id) ?? []).filter((one) => one.action === "skip" && one.occurrence >= now && one.occurrence <= addDays(now, 30)).map((one) => ({ patternId: pattern.id, scheduled: one.occurrence, label: pattern.concept })))
            .sort((a, b) => a.scheduled.localeCompare(b.scheduled))
            .slice(0, 20),
        health: { score: health.score, status: health.status, factors: health.factors, alerts: health.alerts }
    };
}

/** Everything scheduled in the shelf's currency for the next `days` days, for the calendar feed. */
export async function readSchedule(actor: FinanceActor, days: number, now = today()): Promise<{ currency: string; flows: ScheduledFlow[] }> {
    const { currency } = await shelfSettings(actor);
    const code = currency.trim();
    const [plan, subscriptions, recurring, exceptions] = await Promise.all([readPlan(actor, now), listSubscriptions(actor, now), listRecurring(actor), readExceptions(actor)]);
    const debts = plan.debts.filter((debt) => !debt.closed && debt.currency === code);
    return { currency: code, flows: buildSchedule({ currency: code, now, horizon: addDays(now, days), subscriptions, recurring, exceptions, debts }).sort((a, b) => a.date.localeCompare(b.date)) };
}

export async function saveBudget(actor: FinanceActor, input: { id?: string; categoryId: string; limitCents: number; currency: string }): Promise<void> {
    const result = await writeSaveBudget(actor, input);
    await logChange(actor, "budget", input.id ?? null, input.id ? "update" : "create", await nameOf("category", input.categoryId, actor.shelf.key));
    return result;
}

export async function saveDebt(actor: FinanceActor, input: DebtInput): Promise<void> {
    const result = await writeSaveDebt(actor, input);
    await logChange(actor, "debt", input.id ?? null, input.id ? "update" : "create", input.name);
    return result;
}

export async function saveGoal(actor: FinanceActor, input: GoalInput): Promise<void> {
    const result = await writeSaveGoal(actor, input);
    await logChange(actor, "goal", input.id ?? null, input.id ? "update" : "create", input.name);
    return result;
}

export async function removePlanItem(actor: FinanceActor, kind: "budget" | "debt" | "goal", id: string): Promise<void> {
    const name = kind === "budget" ? "" : await nameOf(kind === "debt" ? "debt" : "savings_goal", id, actor.shelf.key);
    const result = await writeRemovePlanItem(actor, kind, id);
    await logChange(actor, kind, id, "delete", name);
    return result;
}
