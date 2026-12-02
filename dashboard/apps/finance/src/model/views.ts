/**
 * What the server hands the screens: plain JSON values, money as cents with
 * the currency beside it, days as "YYYY-MM-DD". Client-safe (types only).
 */

import type { FinanceMode } from "./shelf";

export interface AbilitiesView {
    readonly view: boolean;
    readonly manage: boolean;
    readonly purchases: boolean;
}

export interface CostCenterView {
    readonly id: string;
    readonly name: string;
    readonly code: string;
}

export interface SettingsView {
    readonly mode: FinanceMode;
    readonly currency: string;
    /** An organization's books are always a business. */
    readonly modeLocked: boolean;
    readonly orgName: string | null;
    readonly costCenters: readonly CostCenterView[];
    readonly can: AbilitiesView;
}

export interface AccountView {
    readonly id: string;
    readonly name: string;
    readonly kind: string;
    readonly bankName: string;
    readonly iban: string;
    readonly cardLast4: string;
    readonly currency: string;
    readonly openingBalanceCents: number;
    readonly balanceCents: number;
    readonly status: string;
    readonly movements: number;
}

export interface CategoryView {
    readonly id: string;
    readonly name: string;
    readonly kind: string;
    readonly color: string;
    readonly movements: number;
    readonly rules: number;
}

export interface RuleView {
    readonly id: string;
    readonly matchType: "merchant" | "concept";
    readonly matchValue: string;
    readonly categoryId: string;
    readonly categoryName: string;
}

export interface ContactView {
    readonly id: string;
    readonly name: string;
    readonly taxId: string;
    readonly email: string;
    readonly phone: string;
    readonly notes: string;
    readonly aliases: readonly string[];
    readonly autoCreated: boolean;
    readonly movements: number;
    /** Money in and out with this contact, per currency. */
    readonly totals: readonly { currency: string; inCents: number; outCents: number }[];
}

export interface MovementView {
    readonly id: string;
    readonly date: string;
    readonly type: "income" | "expense" | "transfer";
    readonly transferDirection: "out" | "in" | null;
    readonly amountCents: number;
    readonly currency: string;
    readonly concept: string;
    readonly notes: string;
    readonly method: string;
    readonly counterparty: string;
    readonly accountId: string | null;
    readonly accountName: string;
    readonly categoryId: string | null;
    readonly categoryName: string;
    readonly categorySource: "auto" | "manual";
    readonly contactId: string | null;
    readonly contactName: string;
    readonly costCenterId: string | null;
    readonly source: "manual" | "import" | "bank";
    /** Paired with its other leg (a transfer). */
    readonly transferGroup: string | null;
    /** A refunded purchase or the refund itself: neither counts as income or spending. */
    readonly refunded: boolean;
    readonly refundOf: string | null;
}

export interface MovementPage {
    readonly rows: readonly MovementView[];
    readonly next: { date: string; id: string } | null;
}

export interface OverviewView {
    readonly mode: FinanceMode;
    readonly orgName: string | null;
    readonly accounts: number;
    readonly movements: number;
    /** Every account's balance summed per currency. */
    readonly balances: readonly { currency: string; cents: number }[];
    /** This calendar month, per currency. */
    readonly month: readonly { currency: string; incomeCents: number; expenseCents: number }[];
    readonly topCategories: readonly { name: string; currency: string; cents: number }[];
    readonly recent: readonly MovementView[];
    readonly can: AbilitiesView;
}

export interface ImportResultView {
    readonly format: string;
    readonly added: number;
    readonly skipped: number;
    readonly categorized: number;
    readonly linkedContacts: number;
    readonly createdContacts: number;
    readonly transfers: number;
    readonly transfersToReview: number;
    readonly refunds: number;
}

export interface BankConnectionView {
    readonly id: string;
    readonly provider: "simplefin" | "enable_banking" | "paypal";
    readonly label: string;
    /** `reconnect`: the stored credential no longer opens or the bridge refused it. */
    readonly status: "active" | "error" | "reconnect";
    readonly lastSyncAt: string | null;
    /** A sentence for the screen, empty when the last sync worked. */
    readonly lastError: string;
    readonly accounts: number;
}

export interface ArrangementView {
    readonly id: string;
    readonly fromDate: string;
    readonly toDate: string | null;
    readonly state: "normal" | "free_trial" | "reduced_price" | "shared" | "paused" | "cancelled";
    readonly actualPriceCents: number | null;
    readonly sharedPercent: number | null;
    readonly sharedContactName: string;
}

export interface SubscriptionView {
    readonly id: string;
    readonly name: string;
    readonly priceCents: number;
    readonly currency: string;
    readonly cycle: "daily" | "weekly" | "biweekly" | "monthly" | "bimonthly" | "quarterly" | "semiannual" | "yearly";
    readonly nextBilling: string;
    readonly startDate: string;
    readonly endDate: string | null;
    readonly state: ArrangementView["state"];
    readonly running: boolean;
    readonly accountId: string | null;
    readonly categoryId: string | null;
    readonly contactId: string | null;
    readonly note: string;
    /** What one charge costs the shelf under today's arrangement. */
    readonly effectiveCents: number;
    readonly effectiveMonthlyCents: number;
    readonly savedCents: number;
    readonly arrangements: readonly ArrangementView[];
}

export interface RecurringView {
    readonly id: string;
    readonly concept: string;
    readonly type: "income" | "expense";
    readonly currency: string;
    readonly cycle: SubscriptionView["cycle"];
    readonly averageCents: number;
    readonly occurrences: number;
    readonly lastDate: string;
    readonly nextExpected: string;
    readonly confidence: number;
    readonly dayStart: number | null;
    readonly dayEnd: number | null;
    readonly status: "suggested" | "confirmed" | "dismissed";
    readonly subscriptionId: string | null;
}

export interface SubscriptionsPageView {
    readonly subscriptions: readonly SubscriptionView[];
    readonly recurring: readonly RecurringView[];
    /** Effective monthly cost of the running ones, per currency. */
    readonly monthly: readonly { currency: string; cents: number }[];
}
