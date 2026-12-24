/**
 * Income and expenses per period for the Insights charts, and the same
 * figures as a PDF report between two months: totals, each month, the
 * categories that took most, and each account's balance today. Everything is
 * in the shelf's own currency; movements in another are left out and the
 * report says which currencies those were. Refunded movements and those kept
 * out of the balance are left out, as on every other screen.
 *
 * Server-only.
 */

import { financeTFor } from "./i18n";
import { shelfSettings } from "./setup";
import { cents, financeDb } from "./db";
import { SIGNED_CENTS } from "./accounts";
import type { FinanceActor } from "./access";
import type { PeriodsView } from "../model/views";
import { buildPdf, type PdfLine } from "../model/pdf";
import { periodBounds, recentPeriods, type Granularity } from "../model/periods";

const today = () => new Date().toISOString().slice(0, 10);
const TRUNC: Record<Granularity, string> = { month: "month", quarter: "quarter", year: "year" };

async function flowsByPeriod(actor: FinanceActor, currency: string, granularity: Granularity, from: string, to: string) {
    const db = await financeDb();
    // `TRUNC[granularity]` is one of three literals, never input.
    return db.query<{ start: unknown; income: unknown; expense: unknown }>(
        `SELECT date_trunc('${TRUNC[granularity]}', date)::date AS start,
                SUM(amount_cents) FILTER (WHERE type = 'income') AS income, SUM(amount_cents) FILTER (WHERE type = 'expense') AS expense
           FROM movement WHERE shelf_key = $1 AND currency = $2 AND refunded = false AND excluded_from_balance = false AND date BETWEEN $3::date AND $4::date
          GROUP BY 1 ORDER BY 1`,
        actor.shelf.key,
        currency,
        from,
        to
    );
}

async function topCategories(actor: FinanceActor, currency: string, from: string, to: string, limit: number) {
    const db = await financeDb();
    return db.query<{ name: string | null; cents: unknown }>(
        `SELECT c.name, SUM(m.amount_cents) AS cents FROM movement m LEFT JOIN category c ON c.id = m.category_id
          WHERE m.shelf_key = $1 AND m.currency = $2 AND m.type = 'expense' AND m.refunded = false AND m.excluded_from_balance = false AND m.date BETWEEN $3::date AND $4::date
          GROUP BY c.name ORDER BY 2 DESC LIMIT ${Math.max(1, Math.min(50, Math.floor(limit)))}`,
        actor.shelf.key,
        currency,
        from,
        to
    );
}

const startKey = (value: unknown) => (value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10));

export async function readPeriods(actor: FinanceActor, granularity: Granularity, now = today()): Promise<PeriodsView> {
    const { currency: raw } = await shelfSettings(actor);
    const currency = raw.trim();
    const keys = recentPeriods(now, granularity);
    const from = periodBounds(keys[0]!).from;
    const to = periodBounds(keys.at(-1)!).to;
    const [rows, categories] = await Promise.all([flowsByPeriod(actor, currency, granularity, from, to), topCategories(actor, currency, from, to, 8)]);
    const byStart = new Map(rows.map((row) => [startKey(row.start), row]));
    return {
        currency,
        granularity,
        periods: keys.map((key) => {
            const bounds = periodBounds(key);
            const row = byStart.get(bounds.from);
            return { key, ...bounds, incomeCents: cents(row?.income), expenseCents: cents(row?.expense) };
        }),
        categories: categories.map((row) => ({ name: row.name ?? "", cents: cents(row.cents) }))
    };
}

/** The report between two months ("YYYY-MM"), as PDF bytes and a file name. */
export async function buildReport(actor: FinanceActor, fromMonth: string, toMonth: string, now = new Date()): Promise<{ fileName: string; bytes: Uint8Array }> {
    const [{ t, locale }, settings] = await Promise.all([financeTFor(actor.user.id), shelfSettings(actor)]);
    const currency = settings.currency.trim();
    const from = `${fromMonth}-01`;
    const to = periodBounds(toMonth).to;
    const db = await financeDb();
    const [months, categories, accounts, others] = await Promise.all([
        flowsByPeriod(actor, currency, "month", from, to),
        topCategories(actor, currency, from, to, 15),
        db.query<{ name: string; currency: string; balance: unknown }>(
            `SELECT a.name, a.currency, a.opening_balance_cents + COALESCE((SELECT SUM(${SIGNED_CENTS}) FROM movement m WHERE m.account_id = a.id AND m.excluded_from_balance = false), 0) AS balance
               FROM account a WHERE a.shelf_key = $1 AND a.archived = false ORDER BY a.name LIMIT 200`,
            actor.shelf.key
        ),
        db.query<{ currency: string }>("SELECT DISTINCT currency FROM movement WHERE shelf_key = $1 AND currency <> $2 AND date BETWEEN $3::date AND $4::date LIMIT 20", actor.shelf.key, currency, from, to)
    ]);
    const money = (value: number, code = currency) => new Intl.NumberFormat(locale, { style: "currency", currency: code }).format(value / 100);
    const monthName = (start: string) => new Intl.DateTimeFormat(locale, { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${start}T12:00:00Z`));
    const income = months.reduce((sum, row) => sum + cents(row.income), 0);
    const expense = months.reduce((sum, row) => sum + cents(row.expense), 0);
    const lines: PdfLine[] = [
        { text: t("report.title"), size: 18, bold: true },
        { text: t("report.period", { from: monthName(from), to: monthName(`${toMonth}-01`) }), muted: true },
        { text: t("report.currency", { currency }), muted: true },
        ...(others.length ? [{ text: t("report.otherCurrencies", { codes: others.map((row) => row.currency.trim()).join(", ") }), muted: true }] : []),
        { text: t("report.totals"), size: 13, bold: true, gap: 10 },
        { text: t("report.income"), amount: money(income) },
        { text: t("report.expenses"), amount: money(-expense) },
        { text: t("report.net"), amount: money(income - expense), bold: true },
        { text: t("report.byMonth"), size: 13, bold: true, gap: 10 },
        ...(months.length === 0
            ? [{ text: t("report.noMovements"), muted: true }]
            : months.map((row) => ({ text: `${monthName(startKey(row.start))}   ${t("report.inOut", { income: money(cents(row.income)), expense: money(-cents(row.expense)) })}`, amount: money(cents(row.income) - cents(row.expense)) }))),
        { text: t("report.byCategory"), size: 13, bold: true, gap: 10 },
        ...(categories.length === 0 ? [{ text: t("report.noMovements"), muted: true }] : categories.map((row) => ({ text: row.name ?? t("movements.uncategorized"), amount: money(-cents(row.cents)) }))),
        { text: t("report.accounts"), size: 13, bold: true, gap: 10 },
        ...accounts.map((row) => ({ text: row.name, amount: money(cents(row.balance), row.currency.trim()) }))
    ];
    const made = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(now);
    const bytes = buildPdf(lines, { title: t("report.title"), footer: (page, pages) => t("report.footer", { date: made, page, pages }) });
    return { fileName: `${t("report.fileName")}-${fromMonth}-${toMonth}.pdf`, bytes };
}
