/**
 * Finance's bells: who on a shelf hears of something, and the two that are not
 * a price (a statement imported, a budget gone over). Every kind is declared in
 * the manifest (`notificationKinds`); each is best-effort and never fails the
 * work it reports on.
 *
 * Server-only.
 */

import { financeTFor } from "./i18n";
import { own } from "./own-permission";
import { orgAbilities } from "./access";
import { cents, financeDb } from "./db";
import { host } from "@polaris/app-host";
import type { FinanceActor } from "./access";
import { formatCents } from "../model/money";

export const IMPORT_FINISHED_EVENT = "finance.import-finished";
export const BUDGET_OVER_EVENT = "finance.budget-over";

/** The shelf's owner, or the organization's people who may do `need` with its books. */
export async function shelfPeople(actor: FinanceActor, need: "manage" | "purchases"): Promise<string[]> {
    if (!actor.shelf.orgId) return [actor.user.id];
    const orgId = actor.shelf.orgId;
    const holders = new Set([
        ...(await host.accessHolders.usersWithPermission(own("finance.manage"))),
        ...(need === "purchases" ? await host.accessHolders.usersWithPermission(own("finance.purchases")) : [])
    ]);
    const allowed = await Promise.all(
        [...holders].slice(0, 200).map(async (userId) => {
            const access = await host.workspaceScope.orgAccess({ id: userId, isAdmin: false }, orgId).catch(() => null);
            const can = access ? orgAbilities(access.permissions) : null;
            return can && (need === "manage" ? can.manage : can.purchases) ? userId : null;
        })
    );
    return allowed.filter((userId): userId is string => userId !== null);
}

/** Tells whoever imported that a statement is in, and what it added. */
export async function tellImportFinished(actor: FinanceActor, input: { importId: string; accountName: string; added: number; skipped: number }): Promise<void> {
    try {
        const { t } = await financeTFor(actor.user.id);
        await host.notificationsDispatch.notify({
            userId: actor.user.id,
            event: IMPORT_FINISHED_EVENT,
            title: t("notify.importTitle", { account: input.accountName }),
            body: t("notify.importBody", { added: input.added, skipped: input.skipped }),
            href: "/finance/transactions",
            level: "success",
            metadata: { importId: input.importId },
            dedupKey: `${IMPORT_FINISHED_EVENT}:${input.importId}`
        });
    } catch (error) {
        console.error("finance: an import could not be told:", error);
    }
}

/**
 * Looks at this month's budgets for `categoryIds` and tells the shelf's
 * managers about each one past its limit - once per budget and month, however
 * often it is checked.
 */
export async function checkBudgets(actor: FinanceActor, categoryIds: readonly (string | null)[] | null, today = new Date().toISOString().slice(0, 10)): Promise<void> {
    // Null looks at every budget on the shelf: an import touches more categories than it is worth listing.
    const ids = categoryIds === null ? null : [...new Set(categoryIds.filter((id): id is string => Boolean(id)))];
    if (ids !== null && ids.length === 0) return;
    try {
        const db = await financeDb();
        const month = today.slice(0, 7);
        const over = await db.query<{ id: string; name: string; limit_cents: unknown; currency: string; spent: unknown }>(
            `SELECT * FROM (
                SELECT b.id::text AS id, c.name, b.limit_cents, b.currency,
                       COALESCE((SELECT SUM(m.amount_cents) FROM movement m WHERE m.shelf_key = b.shelf_key AND m.category_id = b.category_id AND m.currency = b.currency
                                  AND m.type = 'expense' AND m.refunded = false AND m.date BETWEEN $3::date AND $4::date), 0) AS spent
                  FROM budget b JOIN category c ON c.id = b.category_id
                 WHERE b.shelf_key = $1 AND ($2::uuid[] IS NULL OR b.category_id = ANY($2::uuid[]))) x
              WHERE x.spent > x.limit_cents`,
            actor.shelf.key,
            ids,
            `${month}-01`,
            today
        );
        if (over.length === 0) return;
        const people = await shelfPeople(actor, "manage");
        await Promise.allSettled(
            over.flatMap((budget) =>
                people.map(async (userId) => {
                    const { t, locale } = await financeTFor(userId);
                    const currency = budget.currency.trim();
                    return host.notificationsDispatch.notify({
                        userId,
                        event: BUDGET_OVER_EVENT,
                        title: t("notify.budgetTitle", { category: budget.name }),
                        body: t("notify.budgetBody", { spent: formatCents(cents(budget.spent), currency, locale), limit: formatCents(cents(budget.limit_cents), currency, locale) }),
                        href: "/finance/plan",
                        level: "warning",
                        metadata: { budgetId: budget.id, month },
                        dedupKey: `${BUDGET_OVER_EVENT}:${budget.id}:${month}`
                    });
                })
            )
        );
    } catch (error) {
        console.error("finance: budgets could not be checked:", error);
    }
}
