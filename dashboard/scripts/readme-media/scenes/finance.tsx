/** Finance: what every account holds, this month in and out, and the latest movements. */

import { Chrome } from "../runtime/chrome";
import { ago, id } from "../fixtures/people";
import { defineScene, type SceneContext } from "../runtime/scene";
import { useFinanceT } from "../../../apps/finance/src/screens/i18n";
import { FinanceFrame } from "../../../apps/finance/src/screens/parts";
import { OverviewScreen } from "../../../apps/finance/src/screens/overview-screen";
import type { MovementView, OverviewView } from "../../../apps/finance/src/model/views";

function movement(
    ctx: SceneContext,
    n: number,
    daysAgo: number,
    type: MovementView["type"],
    amountCents: number,
    concept: string,
    category: string,
    account: string
): MovementView {
    return {
        id: id("finance-movement", n),
        date: ago(ctx.now, daysAgo * 24 * 60).slice(0, 10),
        type,
        transferDirection: null,
        amountCents,
        currency: "EUR",
        concept,
        notes: "",
        method: "",
        counterparty: "",
        accountId: id("finance-account", account === "main" ? 1 : 2),
        accountName:
            account === "main" ? ctx.say("Main account", "Cuenta principal") : ctx.say("Savings", "Ahorro"),
        categoryId: null,
        categoryName: category,
        categorySource: "auto",
        contactId: null,
        contactName: "",
        costCenterId: null,
        source: "bank",
        transferGroup: null,
        refunded: false,
        refundOf: null,
        merchant: concept,
        flagged: false,
        flagNote: "",
        splitOf: null,
        splitParts: 0
    };
}

function overview(ctx: SceneContext): OverviewView {
    const say = ctx.say;
    return {
        mode: "personal",
        orgName: null,
        accounts: 2,
        movements: 148,
        balances: [{ currency: "EUR", cents: 1_284_650 }],
        month: [{ currency: "EUR", incomeCents: 342_000, expenseCents: 187_435 }],
        topCategories: [
            { name: say("Housing", "Vivienda"), currency: "EUR", cents: 95_000 },
            { name: say("Groceries", "Supermercado"), currency: "EUR", cents: 38_420 },
            { name: say("Transport", "Transporte"), currency: "EUR", cents: 16_890 },
            { name: say("Eating out", "Restaurantes"), currency: "EUR", cents: 14_275 },
            { name: say("Subscriptions", "Suscripciones"), currency: "EUR", cents: 4_297 }
        ],
        recent: [
            movement(ctx, 1, 0, "expense", -6_384, "Example Market", say("Groceries", "Supermercado"), "main"),
            movement(ctx, 2, 1, "expense", -1_299, "Example Streaming", say("Subscriptions", "Suscripciones"), "main"),
            movement(ctx, 3, 2, "expense", -4_250, say("Fuel station", "Gasolinera"), say("Transport", "Transporte"), "main"),
            movement(ctx, 4, 3, "income", 342_000, say("Salary", "Nómina"), say("Income", "Ingresos"), "main"),
            movement(ctx, 5, 4, "expense", -95_000, say("Rent", "Alquiler"), say("Housing", "Vivienda"), "main"),
            movement(ctx, 6, 6, "expense", -2_860, say("Corner bistro", "Bistró de la esquina"), say("Eating out", "Restaurantes"), "main")
        ],
        can: { view: true, manage: true, purchases: true }
    };
}

/** The page `/finance` draws: the app's frame around the overview. */
function Finance() {
    const t = useFinanceT();
    return (
        <FinanceFrame title={t("tabs.overview")} hint={t("hint.overview")} shelf="personal">
            <OverviewScreen manager />
        </FinanceFrame>
    );
}

export const finance = defineScene({
    id: "finance",
    app: "finance",
    path: "/finance",
    actions: (ctx) => ({ readOverviewAction: () => ({ ok: true, overview: overview(ctx) }) }),
    render: () => (
        <Chrome>
            <Finance />
        </Chrome>
    )
});
