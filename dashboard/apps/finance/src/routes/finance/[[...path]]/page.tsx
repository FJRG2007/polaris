/**
 * Finance: `/finance` is the overview, `/finance/transactions` the movements,
 * `/finance/accounts`, `/finance/contacts`, `/finance/categories` and
 * `/finance/settings` the rest. `/finance/admin` is the app's administrator
 * settings (the instance's Enable Banking application), drawn only inside
 * Management > Polaris apps > Finance > Settings (`/admin/apps/finance/settings`);
 * at its own address it is not found. The server hands over the frame, who is asking
 * and the shelf they have open, and nothing else; the screens read their data
 * in the browser, painted from the last answer at once, so the frame is on
 * screen before any request has left.
 */

import { host } from "@polaris/app-host";
import { notFound } from "next/navigation";
import { financeT } from "../../../lib/i18n";
import { actorFor } from "../../../lib/access";
import { own } from "../../../lib/own-permission";
import { FinanceFrame } from "../../../screens/parts";
import { VenuesScreen } from "../../../screens/venues-screen";
import { PaymentsScreen } from "../../../screens/payments-screen";
import { InvoicesScreen } from "../../../screens/invoices-screen";
import { PricesScreen } from "../../../screens/prices-screen";
import { InsightsScreen } from "../../../screens/insights-screen";
import { PlanScreen } from "../../../screens/plan-screen";
import { SubscriptionsScreen } from "../../../screens/subscriptions-screen";
import { BankingScreen } from "../../../screens/banking-screen";
import { BankAppsAdmin } from "../../../screens/bank-apps-admin";
import { financeScreen } from "../../../screens/sections";
import { OverviewScreen } from "../../../screens/overview-screen";
import { AccountsScreen } from "../../../screens/accounts-screen";
import { ContactsScreen } from "../../../screens/contacts-screen";
import { SettingsScreen } from "../../../screens/settings-screen";
import { MovementsScreen } from "../../../screens/movements-screen";
import { CategoriesScreen } from "../../../screens/categories-screen";

export const dynamic = "force-dynamic";

export default async function FinancePage({ params }: { params: Promise<Record<string, string | string[]>> }) {
    const [user, raw, t] = await Promise.all([host.session.requirePermission(own("finance.view")), params.then((all) => all.path), financeT()]);
    const path = Array.isArray(raw) ? raw : raw ? [raw] : [];
    // Drawn inside the admin settings page, which draws the frame around it.
    if (path.length === 1 && path[0] === "admin") {
        if (!user.isAdmin) notFound();
        return <BankAppsAdmin />;
    }
    const screen = financeScreen(path);
    if (!screen) notFound();
    // The same decision every action takes on the server: the Polaris permission and the shelf's role.
    const actor = await actorFor(user).catch(() => null);
    if (!actor) notFound();
    const manager = actor.can.manage;
    if (screen.manager && !manager) notFound();
    return (
        <FinanceFrame title={t(screen.key)} hint={t(screen.hint)} shelf={actor.shelf.key}>
            {screen.path === "payments" ? (
                <PaymentsScreen manager={manager} />
            ) : screen.path === "invoices" ? (
                <InvoicesScreen manager={manager} />
            ) : screen.path === "venues" ? (
                <VenuesScreen manager={manager} />
            ) : screen.path === "prices" ? (
                <PricesScreen manager={manager} />
            ) : screen.path === "insights" ? (
                <InsightsScreen manager={manager} />
            ) : screen.path === "plan" ? (
                <PlanScreen manager={manager} />
            ) : screen.path === "subscriptions" ? (
                <SubscriptionsScreen manager={manager} />
            ) : screen.path === "banking" ? (
                <BankingScreen manager={manager} />
            ) : screen.path === "transactions" ? (
                <MovementsScreen manager={manager} />
            ) : screen.path === "accounts" ? (
                <AccountsScreen manager={manager} />
            ) : screen.path === "contacts" ? (
                <ContactsScreen manager={manager} />
            ) : screen.path === "categories" ? (
                <CategoriesScreen manager={manager} />
            ) : screen.path === "settings" ? (
                <SettingsScreen />
            ) : (
                <OverviewScreen manager={manager} />
            )}
        </FinanceFrame>
    );
}
