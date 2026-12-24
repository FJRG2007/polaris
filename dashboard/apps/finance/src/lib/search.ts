/**
 * What Polaris search finds in Finance. Two doors, both declared in the
 * manifest: `polaris_search` (the MCP search, `mcpSearch`), which reads the
 * caller's own books because an MCP call carries no workspace choice, and the
 * search box's records (`provides.searchRecords`), which reads the shelf the
 * person has open, as the screens do. Accounts, contacts and movements whose
 * name or concept has the query; nothing for an account without `finance.view`.
 *
 * Server-only.
 */

import { financeTFor } from "./i18n";
import { own } from "./own-permission";
import { host } from "@polaris/app-host";
import { foldText } from "../model/text";
import { shelfKey } from "../model/shelf";
import { financeDb, cents, day } from "./db";
import { formatCents } from "../model/money";
import type { AppHostTypes } from "@polaris/app-host";
import { actorFor, type FinanceActor } from "./access";

type AppMcpSearchHandler = AppHostTypes["AppMcpSearchHandler"];

interface Found {
    readonly accounts: readonly { id: string; name: string; currency: string }[];
    readonly contacts: readonly { id: string; name: string }[];
    readonly movements: readonly { id: string; concept: string; date: string; amountCents: number; currency: string; type: string }[];
}

/** `%query%` for LIKE over folded text, with LIKE's own characters escaped. */
function pattern(query: string): string | null {
    const folded = foldText(query.trim().slice(0, 100));
    return folded.length >= 2 ? `%${folded.replace(/[%_\\]/g, (match) => `\\${match}`)}%` : null;
}

async function find(shelf: string, query: string, limit: number): Promise<Found> {
    const like = pattern(query);
    if (!like) return { accounts: [], contacts: [], movements: [] };
    const db = await financeDb();
    const [accounts, contacts, movements] = await Promise.all([
        db.query<{ id: string; name: string; currency: string }>("SELECT id::text AS id, name, currency FROM account WHERE shelf_key = $1 AND archived = false AND lower(name) LIKE $2 ORDER BY lower(name) LIMIT $3", shelf, like, limit),
        db.query<{ id: string; name: string }>(
            "SELECT id::text AS id, name FROM contact WHERE shelf_key = $1 AND (lower(name) LIKE $2 OR EXISTS (SELECT 1 FROM unnest(aliases) a WHERE lower(a) LIKE $2)) ORDER BY lower(name) LIMIT $3",
            shelf,
            like,
            limit
        ),
        db.query<{ id: string; concept: string; date: unknown; amount_cents: unknown; currency: string; type: string }>(
            "SELECT id::text AS id, concept, date, amount_cents, currency, type FROM movement WHERE shelf_key = $1 AND (lower(concept) LIKE $2 OR lower(counterparty) LIKE $2) ORDER BY date DESC, id DESC LIMIT $3",
            shelf,
            like,
            limit
        )
    ]);
    return {
        accounts: accounts.map((row) => ({ ...row, currency: row.currency.trim() })),
        contacts,
        movements: movements.map((row) => ({ id: row.id, concept: row.concept, date: day(row.date), amountCents: cents(row.amount_cents), currency: row.currency.trim(), type: row.type }))
    };
}

const personal = (userId: string) => shelfKey({ orgId: null, userId });

const movementsSearch: AppMcpSearchHandler = async (query, context, limit) => {
    const found = await find(personal(context.userId), query, limit);
    return found.movements.map((row) => ({
        id: row.id,
        name: row.concept,
        where: row.date,
        keywords: [row.type, row.currency],
        next: [{ tool: "finance_transactions", args: { search: row.concept.slice(0, 120), limit: 10 } }]
    }));
};

const accountsSearch: AppMcpSearchHandler = async (query, context, limit) => {
    const found = await find(personal(context.userId), query, limit);
    return found.accounts.map((row) => ({ id: row.id, name: row.name, keywords: [row.currency], next: [{ tool: "finance_accounts" }] }));
};

export const financeMcpSearch: Readonly<Record<string, AppMcpSearchHandler>> = {
    "finance.movements": movementsSearch,
    "finance.accounts": accountsSearch
};

/**
 * The search box's records: the shelf the person has open, each kind in turn
 * so one cannot crowd out the others. A movement opens the Movements list
 * searched for its concept; an account and a contact open their screens.
 */
export async function searchRecords(userId: string, query: string, limit: number): Promise<{ id: string; label: string; detail: string; href: string }[]> {
    const user = await host.workspaceScope.activeAccount(userId);
    if (!user || !(await host.session.sessionCan(user, own("finance.view")))) return [];
    const actor: FinanceActor | null = await actorFor(user).catch(() => null);
    if (!actor?.can.view) return [];
    const [found, { t, locale }] = await Promise.all([find(actor.shelf.key, query, limit), financeTFor(userId)]);
    const where = actor.shelf.orgName ? ` - ${actor.shelf.orgName}` : "";
    const lists = [
        found.accounts.map((row) => ({ id: row.id, label: row.name, detail: `${t("search.account")}${where}`, href: "/finance/accounts" })),
        found.contacts.map((row) => ({ id: row.id, label: row.name, detail: `${t("search.contact")}${where}`, href: `/finance/contacts?q=${encodeURIComponent(row.name)}` })),
        found.movements.map((row) => ({
            id: row.id,
            label: row.concept,
            detail: `${t("search.movement")} - ${row.date} - ${formatCents(row.type === "expense" ? -row.amountCents : row.amountCents, row.currency, locale)}${where}`,
            href: `/finance/transactions?q=${encodeURIComponent(row.concept.slice(0, 120))}`
        }))
    ];
    const hits: { id: string; label: string; detail: string; href: string }[] = [];
    for (let at = 0; hits.length < limit && lists.some((list) => at < list.length); at++) {
        for (const list of lists) if (at < list.length) hits.push(list[at]!);
    }
    return hits.slice(0, limit);
}
