/**
 * What the server hands the screens: plain JSON values, money as cents with
 * the currency beside it, days as "YYYY-MM-DD". Client-safe (types only).
 */

import type { FinanceMode } from "./shelf";
import type { BaseUnit, PriceStatus, ReviewReason } from "./unit-price";
import type { VenueMetrics } from "./venue-ledger";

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
    readonly matchType: "merchant" | "concept" | "description" | "amount";
    readonly matchValue: string;
    readonly categoryId: string;
    readonly categoryName: string;
    readonly minCents: number | null;
    readonly maxCents: number | null;
    readonly direction: "any" | "in" | "out";
    /** typed: written on the Categories screen; learned: kept from a category picked by hand. */
    readonly origin: "typed" | "learned";
    /** How many movements it has filed. */
    readonly hits: number;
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
    /** The merchant the concept names, as a person would say it. */
    readonly merchant: string;
    readonly flagged: boolean;
    readonly flagNote: string;
    /** The movement this one was split from; null for an original. */
    readonly splitOf: string | null;
    /** How many parts of it were split off. */
    readonly splitParts: number;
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
    /** The statement's closing balance against the books' one on the same day, when the file printed one. */
    readonly reconciliation?: { readonly day: string; readonly bankCents: number; readonly bookCents: number; readonly differenceCents: number } | null;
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
    /** When the bank's consent ends (Enable Banking); null when it does not. */
    readonly validUntil: string | null;
    readonly accounts: number;
    /** A PayPal connection read through the instance's partner consent rather than the person's own app. */
    readonly partner: boolean;
}

/** A provider application the whole instance connects banks through; its credential never leaves the server. */
export interface BankProviderAppView {
    readonly provider: "enable_banking";
    readonly configured: boolean;
    /** The application id, safe to show. */
    readonly publicId: string;
    readonly updatedAt: string | null;
}

/** The instance's PayPal partner setup; its secret never leaves the server. */
export interface PayPalPartnerView {
    readonly configured: boolean;
    /** The partner's client id and merchant id, safe to show. */
    readonly clientId: string;
    readonly partnerMerchantId: string;
    readonly environment: "live" | "sandbox";
    readonly updatedAt: string | null;
}

export interface BankChoiceView {
    readonly name: string;
    readonly country: string;
    readonly maxConsentDays: number;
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
    readonly businessDay: "none" | "next" | "previous";
    readonly passThrough: boolean;
    /** Another pattern that looks like the same movement found twice. */
    readonly duplicateOf: string | null;
}

export interface SubscriptionsPageView {
    readonly subscriptions: readonly SubscriptionView[];
    readonly recurring: readonly RecurringView[];
    /** Effective monthly cost of the running ones, per currency. */
    readonly monthly: readonly { currency: string; cents: number }[];
    /** The last periods of each running subscription, newest first, paid or not. */
    readonly periods: readonly SubscriptionPeriodsView[];
}

export interface SubscriptionPeriodsView {
    readonly subscriptionId: string;
    readonly periods: readonly { periodStart: string; paid: boolean; movementId: string | null; movementDate: string | null; amountCents: number | null }[];
}

export interface ChargeCandidateView {
    readonly id: string;
    readonly date: string;
    readonly concept: string;
    readonly amountCents: number;
    /** It reads as a charge of the subscription (payee and amount). */
    readonly likely: boolean;
}

export interface BudgetView {
    readonly id: string;
    readonly categoryId: string;
    readonly categoryName: string;
    readonly limitCents: number;
    readonly currency: string;
    /** Spent this calendar month in the category, refunds left out. */
    readonly spentCents: number;
    readonly percent: number;
    readonly status: "ok" | "near" | "over";
}

export interface DebtView {
    readonly id: string;
    readonly name: string;
    readonly direction: "owe" | "owed";
    readonly kind: "loan" | "mortgage" | "card" | "installments" | "personal" | "other";
    readonly principalCents: number;
    readonly currency: string;
    readonly annualRateBps: number;
    readonly monthlyPaymentCents: number;
    readonly startDate: string;
    readonly paidCents: number;
    readonly remainingCents: number;
    readonly payoffDate: string | null;
    readonly monthsLeft: number | null;
    readonly interestLeftCents: number;
    readonly contactName: string;
    readonly closed: boolean;
}

export interface GoalView {
    readonly id: string;
    readonly name: string;
    readonly targetCents: number;
    readonly currency: string;
    readonly deadline: string | null;
    readonly savedCents: number;
    readonly percent: number;
    readonly monthlyNeededCents: number | null;
    readonly late: boolean;
    readonly reserved: boolean;
}

export interface PlanView {
    readonly budgets: readonly BudgetView[];
    readonly debts: readonly DebtView[];
    readonly goals: readonly GoalView[];
    readonly groups: readonly GroupBudgetView[];
    readonly wishes: readonly WishView[];
    readonly ventures: readonly VentureView[];
}

/** A monthly limit over several categories. */
export interface GroupBudgetView {
    readonly id: string;
    readonly name: string;
    readonly limitCents: number;
    readonly currency: string;
    readonly categoryIds: readonly string[];
    readonly categoryNames: readonly string[];
    readonly spentCents: number;
    readonly percent: number;
    readonly status: "ok" | "near" | "over";
}

export interface WishView {
    readonly id: string;
    readonly name: string;
    readonly url: string;
    readonly targetCents: number | null;
    readonly currency: string;
    readonly priority: 1 | 2 | 3;
    readonly note: string;
    readonly boughtOn: string | null;
    readonly boughtCents: number | null;
    /** The ten newest prices seen. */
    readonly prices: readonly { cents: number; seenOn: string; store: string }[];
    readonly latestCents: number | null;
    readonly lowestCents: number | null;
    readonly lowestStore: string;
    readonly atTarget: boolean;
    readonly changeBps: number | null;
    /** An expense that looks like its purchase, while it is not marked bought. */
    readonly spotted: { readonly movementId: string; readonly date: string; readonly concept: string; readonly amountCents: number } | null;
}

export interface VentureView {
    readonly id: string;
    readonly name: string;
    readonly currency: string;
    readonly note: string;
    readonly closed: boolean;
    /** The twenty newest entries. */
    readonly entries: readonly { id: string; kind: "invest" | "return" | "value"; amountCents: number; date: string }[];
    readonly investedCents: number;
    readonly returnedCents: number;
    readonly valueCents: number;
    readonly valuedOn: string | null;
    readonly gainCents: number;
    readonly multiple: number | null;
}

/** One page of the change history, newest first. */
export interface HistoryView {
    readonly rows: readonly { id: string; at: string; actorName: string; entity: string; entityId: string | null; action: "create" | "update" | "delete"; summary: string }[];
    readonly next: { at: string; id: string } | null;
}

/** Income and expenses per period, in the shelf's currency, oldest first. */
export interface PeriodsView {
    readonly currency: string;
    readonly granularity: "month" | "quarter" | "year";
    readonly periods: readonly { key: string; from: string; to: string; incomeCents: number; expenseCents: number }[];
    readonly categories: readonly { name: string; cents: number }[];
}

export interface CalendarFeedView {
    /** Whether a feed address exists; the address itself is shown once, when it is made. */
    readonly active: boolean;
    readonly createdAt: string | null;
}

export interface InsightsView {
    /** The currency the figures are in: the shelf's own; other currencies are listed apart, never summed. */
    readonly currency: string;
    readonly otherCurrencies: readonly string[];
    readonly balanceCents: number;
    readonly netWorthCents: number;
    readonly owedCents: number;
    readonly owedToYouCents: number;
    readonly avgMonthlyIncomeCents: number;
    readonly avgMonthlyExpenseCents: number;
    /** Left to spend this month once what is scheduled until its end and the reserved savings are set aside. */
    readonly safeToSpendCents: number;
    readonly forecast: { readonly days: readonly { date: string; balanceCents: number }[]; readonly lowest: { date: string; balanceCents: number }; readonly monthEnd: { date: string; balanceCents: number } };
    readonly upcoming: readonly { date: string; cents: number; label: string; patternId?: string; scheduled?: string; exception?: "skip" | "move" | "amount" | null }[];
    /** Occurrences of the next 30 days skipped by hand, so they can be put back. */
    readonly skipped: readonly { patternId: string; scheduled: string; label: string }[];
    readonly health: {
        readonly score: number;
        readonly status: "excellent" | "good" | "fair" | "poor" | "critical";
        readonly factors: readonly { key: string; score: number; status: "good" | "warning" | "critical"; value: number; unit: "months" | "percent" | "cents" }[];
        readonly alerts: readonly { type: string; severity: "critical" | "warning" | "info"; cents?: number; percent?: number; months?: number; date?: string }[];
    };
}

/** One price seen for a supplier's article, and what it was compared with. */
export interface PriceView {
    readonly id: string;
    readonly date: string;
    readonly supplierId: string | null;
    readonly supplierName: string;
    readonly articleId: string | null;
    readonly articleName: string | null;
    readonly description: string;
    readonly currency: string;
    readonly quantity: number;
    readonly unit: string;
    readonly packSize: string;
    readonly lineCents: number;
    readonly discountCents: number;
    readonly vatBps: number;
    readonly depositCents: number;
    readonly shippingCents: number;
    readonly netCents: number;
    readonly baseUnit: BaseUnit;
    /** Net cents per base unit, in thousandths of a cent. */
    readonly basePriceMilli: number;
    readonly previousMilli: number | null;
    readonly previousDate: string | null;
    readonly changeBps: number | null;
    readonly status: PriceStatus;
    readonly reviewReason: ReviewReason | null;
    readonly source: "manual" | "document" | "automation" | "feed";
}

export interface PricesView {
    readonly thresholdBps: number;
    readonly alerts: number;
    readonly reviews: number;
    readonly rows: readonly PriceView[];
}

/** An app that can link a venue here, and the venues the reader may link from it. */
export interface VenueProviderView {
    readonly app: string;
    readonly appName: string;
    readonly venues: readonly { readonly id: string; readonly name: string; readonly currency: string }[];
    /** A message key when the app could not list them. */
    readonly error: string | null;
}

export interface VenueLinkView {
    readonly id: string;
    readonly provider: string;
    readonly venueId: string;
    readonly venueName: string;
    readonly currency: string;
    readonly costCenterId: string | null;
    readonly costCenterName: string | null;
    readonly accountId: string | null;
    readonly accountName: string | null;
    /** The last month read back complete, "YYYY-MM"; "" before the first. */
    readonly syncedThrough: string;
    readonly lastSyncAt: string | null;
    /** A message key for the last sync's failure, "" when it went well. */
    readonly lastError: string;
}

export interface VenuesPageView {
    readonly links: readonly VenueLinkView[];
    readonly providers: readonly VenueProviderView[];
    readonly business: boolean;
    readonly canManage: boolean;
}

export interface VenueMetricsView {
    readonly link: VenueLinkView;
    readonly currency: string;
    readonly metrics: VenueMetrics;
    readonly months: readonly { readonly month: string; readonly salesCents: number; readonly purchasesCents: number }[];
    readonly days: readonly { readonly day: string; readonly salesCents: number }[];
    readonly alerts: readonly { readonly id: string; readonly description: string; readonly supplierName: string; readonly changeBps: number | null; readonly status: "alert" | "review"; readonly date: string }[];
}

/** A balance the bank reported, against what the books say for the end of that day. */
export interface SnapshotView {
    readonly id: string;
    readonly day: string;
    readonly source: "statement" | "bank" | "manual";
    readonly bankCents: number;
    readonly bookCents: number;
    readonly differenceCents: number;
}

/** An account's movements with the balance after each, newest first, and the bank's balances to compare. */
export interface BalanceHistoryView {
    readonly accountId: string;
    readonly currency: string;
    readonly balanceCents: number;
    readonly rows: readonly { readonly id: string; readonly date: string; readonly concept: string; readonly signedCents: number; readonly balanceCents: number }[];
    readonly snapshots: readonly SnapshotView[];
}

/** A Polaris note linked to a movement. */
export interface LinkedNoteView {
    readonly id: string;
    readonly title: string;
    readonly excerpt: string;
}

export interface MovementDetailView {
    readonly notes: readonly LinkedNoteView[];
    /** Whether the reader may use Notes at all. */
    readonly notesAvailable: boolean;
    readonly parts: readonly MovementView[];
}

export interface PendingView {
    readonly id: string;
    readonly direction: "in" | "out";
    readonly concept: string;
    readonly amountCents: number;
    readonly currency: string;
    readonly dueOn: string | null;
    readonly contactId: string | null;
    readonly contactName: string;
    readonly groupId: string | null;
    readonly groupName: string;
    readonly status: "open" | "settled" | "canceled";
    readonly note: string;
    readonly paidCents: number;
    readonly leftCents: number;
    readonly daysLate: number;
    readonly steps: readonly { readonly id: string; readonly amountCents: number; readonly paidOn: string; readonly movementId: string | null }[];
}

export interface PaymentGroupView {
    readonly id: string;
    readonly name: string;
    readonly currency: string;
    readonly note: string;
    readonly closed: boolean;
    readonly totalCents: number;
    readonly paidCents: number;
    readonly leftCents: number;
    readonly count: number;
    readonly nextDue: string | null;
    readonly projection: readonly { readonly month: string; readonly inCents: number; readonly outCents: number; readonly runningCents: number }[];
}

export interface InstallmentPlanView {
    readonly id: string;
    readonly providerId: string;
    readonly concept: string;
    readonly totalCents: number;
    readonly feeCents: number;
    readonly installments: number;
    readonly paidCount: number;
    readonly cycle: "weekly" | "biweekly" | "monthly";
    readonly firstDue: string;
    readonly perInstallmentCents: number;
    readonly outstandingCents: number;
    readonly nextDue: string | null;
}

export interface ProviderView {
    readonly id: string;
    readonly name: string;
    readonly limitCents: number | null;
    readonly currency: string;
    readonly maxInstallments: number | null;
    readonly minPurchaseCents: number | null;
    readonly outstandingCents: number;
    readonly availableCents: number | null;
    readonly plans: readonly InstallmentPlanView[];
}

export interface ContactMethodView {
    readonly id: string;
    readonly contactId: string;
    readonly contactName: string;
    readonly kind: string;
    readonly value: string;
    readonly label: string;
}

export interface PaymentsView {
    readonly pending: readonly PendingView[];
    readonly groups: readonly PaymentGroupView[];
    readonly providers: readonly ProviderView[];
    readonly methods: readonly ContactMethodView[];
    /** Open money per currency: to collect and to pay. */
    readonly totals: readonly { readonly currency: string; readonly inCents: number; readonly outCents: number }[];
}

/** A movement that may settle a pending payment. */
export interface SettleCandidateView {
    readonly id: string;
    readonly date: string;
    readonly concept: string;
    readonly amountCents: number;
    readonly likely: boolean;
}
