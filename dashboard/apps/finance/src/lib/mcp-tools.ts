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
import { listMovements } from "./movements";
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

export const financeMcpTools: Readonly<Record<string, AppMcpToolHandler>> = {
    finance_accounts: accounts,
    finance_transactions: transactions
};
