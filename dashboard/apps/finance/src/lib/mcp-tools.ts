/**
 * The MCP tools Finance's manifest declares, for Polar and any MCP client.
 * The host has already checked the tool's permission for the caller. A call
 * carries no workspace choice, so the tools read the caller's own books; an
 * organization's are read from its screens, where the shelf is picked.
 *
 * Server-only.
 */

import { listAccounts } from "./accounts";
import { shelfKey } from "../model/shelf";
import { readPayments } from "./payments";
import { listCategories } from "./categories";
import { readPlan, readSchedule } from "./plan";
import { listMovements, setMovementCategory } from "./movements";
import type { FinanceActor } from "./access";
import { movementListInput } from "../model/schemas";
import type { AppHostTypes } from "@polaris/app-host";

type AppMcpToolHandler = AppHostTypes["AppMcpToolHandler"];

/** The caller's personal books, read-only: the tool's permission is all the host checked. */
function personalReader(userId: string): FinanceActor {
    return {
        user: { id: userId } as FinanceActor["user"],
        shelf: { orgId: null, userId, orgName: null, key: shelfKey({ orgId: null, userId }) },
        can: { view: true, manage: false, purchases: false }
    };
}

const accounts: AppMcpToolHandler = async (_input, context) => {
    const rows = await listAccounts(personalReader(context.userId));
    return {
        output: {
            count: rows.length,
            items: rows.map((row) => ({ id: row.id, name: row.name, kind: row.kind, currency: row.currency, balanceCents: row.balanceCents }))
        }
    };
};

const transactions: AppMcpToolHandler = async (input, context) => {
    const parsed = movementListInput.safeParse({
        search: typeof input.search === "string" ? input.search : "",
        limit: typeof input.limit === "number" ? Math.min(100, Math.max(1, Math.trunc(input.limit))) : 25
    });
    if (!parsed.success) return { refused: "The search or the number of movements is not valid." };
    const page = await listMovements(personalReader(context.userId), parsed.data);
    return {
        output: {
            count: page.rows.length,
            items: page.rows.map((row) => ({
                id: row.id,
                date: row.date,
                description: row.concept,
                amountCents: row.type === "expense" || row.transferDirection === "out" ? -row.amountCents : row.amountCents,
                currency: row.currency,
                category: row.categoryName,
                contact: row.contactName || row.counterparty
            }))
        }
    };
};

/** The caller's personal books to change: the host checked `finance.manage` for the tool. */
function personalManager(userId: string): FinanceActor {
    return { ...personalReader(userId), can: { view: true, manage: true, purchases: true } };
}

const budgets: AppMcpToolHandler = async (_input, context) => {
    const plan = await readPlan(personalReader(context.userId));
    const items = [
        ...plan.budgets.map((one) => ({ name: one.categoryName, kind: "category", limitCents: one.limitCents, spentCents: one.spentCents, currency: one.currency, status: one.status })),
        ...plan.groups.map((one) => ({ name: one.name, kind: "group", limitCents: one.limitCents, spentCents: one.spentCents, currency: one.currency, status: one.status }))
    ];
    return { output: { count: items.length, items } };
};

const forecast: AppMcpToolHandler = async (input, context) => {
    const days = typeof input.days === "number" ? Math.min(180, Math.max(1, Math.trunc(input.days))) : 30;
    const schedule = await readSchedule(personalReader(context.userId), days);
    const items = schedule.flows
        .slice()
        .sort((a, b) => a.date.localeCompare(b.date))
        .slice(0, 200)
        .map((flow) => ({ date: flow.date, description: flow.label, amountCents: flow.cents, currency: schedule.currency }));
    return { output: { count: items.length, totalCents: items.reduce((sum, item) => sum + item.amountCents, 0), currency: schedule.currency, items } };
};

const pending: AppMcpToolHandler = async (_input, context) => {
    const view = await readPayments(personalReader(context.userId));
    const items = view.pending
        .filter((one) => one.status === "open" && one.leftCents > 0)
        .slice(0, 100)
        .map((one) => ({ id: one.id, description: one.concept, direction: one.direction, leftCents: one.leftCents, currency: one.currency, dueOn: one.dueOn ?? "", contact: one.contactName }));
    return { output: { count: items.length, items } };
};

const categorize: AppMcpToolHandler = async (input, context) => {
    const movementId = typeof input.movementId === "string" ? input.movementId : "";
    const category = typeof input.category === "string" ? input.category.trim() : "";
    if (!/^[0-9a-f-]{36}$/i.test(movementId) || !category) return { refused: "Give a movement id from finance_transactions and a category name." };
    const actor = personalManager(context.userId);
    const found = (await listCategories(actor)).find((one) => one.name.toLowerCase() === category.toLowerCase() || one.id === category);
    if (!found) return { refused: `There is no category called "${category.slice(0, 80)}".` };
    try {
        await setMovementCategory(actor, movementId, found.id);
    } catch {
        return { refused: "That movement is not in your books." };
    }
    return { output: { movementId, category: found.name } };
};

export const financeMcpTools: Readonly<Record<string, AppMcpToolHandler>> = {
    finance_accounts: accounts,
    finance_transactions: transactions,
    finance_budgets: budgets,
    finance_forecast: forecast,
    finance_pending_payments: pending,
    finance_categorize: categorize
};
