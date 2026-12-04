/**
 * The screens of `/finance`, one route each. Polaris' own rail and phone
 * drawer list them from the manifest's `sections`; this is the route table
 * the page serves, and a test holds the two together. Client-safe.
 */

export type FinanceScreenId = "invoices" | "payments" | "venues" | "prices" | "insights" | "plan" | "subscriptions" | "banking" | "" | "transactions" | "accounts" | "contacts" | "categories" | "settings";

export interface FinanceScreenRoute {
    /** The path segment under `/finance`; empty for the overview. */
    readonly path: FinanceScreenId;
    readonly key: `tabs.${"overview" | Exclude<FinanceScreenId, "">}`;
    readonly hint: `hint.${"overview" | Exclude<FinanceScreenId, "">}`;
    /** Only somebody who may change the books is offered it at all. */
    readonly manager: boolean;
}

export const FINANCE_SCREENS: readonly FinanceScreenRoute[] = [
    { path: "", key: "tabs.overview", hint: "hint.overview", manager: false },
    { path: "transactions", key: "tabs.transactions", hint: "hint.transactions", manager: false },
    { path: "accounts", key: "tabs.accounts", hint: "hint.accounts", manager: false },
    { path: "contacts", key: "tabs.contacts", hint: "hint.contacts", manager: false },
    { path: "categories", key: "tabs.categories", hint: "hint.categories", manager: true },
    { path: "settings", key: "tabs.settings", hint: "hint.settings", manager: true },
    { path: "banking", key: "tabs.banking", hint: "hint.banking", manager: true },
    { path: "subscriptions", key: "tabs.subscriptions", hint: "hint.subscriptions", manager: false },
    { path: "payments", key: "tabs.payments", hint: "hint.payments", manager: false },
    { path: "invoices", key: "tabs.invoices", hint: "hint.invoices", manager: false },
    { path: "plan", key: "tabs.plan", hint: "hint.plan", manager: false },
    { path: "insights", key: "tabs.insights", hint: "hint.insights", manager: false },
    { path: "prices", key: "tabs.prices", hint: "hint.prices", manager: false },
    { path: "venues", key: "tabs.venues", hint: "hint.venues", manager: false }
];

/** The screen at `path` (the segments after `/finance`), or null when there is none. */
export function financeScreen(path: readonly string[]): FinanceScreenRoute | null {
    if (path.length > 1) return null;
    return FINANCE_SCREENS.find((screen) => screen.path === (path[0] ?? "")) ?? null;
}

export function financeHref(screen: FinanceScreenRoute): string {
    return screen.path ? `/finance/${screen.path}` : "/finance";
}
