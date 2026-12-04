/**
 * Every input Finance accepts, as one schema each. The screens check a form
 * against the same schema as it is typed; the server parses it again before
 * anything is read, so a hand-made request is held to the same rules.
 * Strings are trimmed before they are checked. Client-safe.
 */

import { z } from "zod";
import { CYCLES } from "./cycle";
import { MAX_CENTS } from "./money";
import { RULE_DIRECTIONS, RULE_KINDS } from "./rules";
import { ENABLE_BANKING_COUNTRIES, PAYPAL_PAYER_ID, PROVIDERS_WITH_APP, looksLikePrivateKey } from "./banking";
import { SUBSCRIPTION_STATES } from "./subscriptions";
import { BUSINESS_DAY_RULES, INSTALLMENT_CYCLES } from "./payments";

const uuid = z.string().uuid();
const text = (max: number) => z.string().trim().max(max);
const name = z.string().trim().min(1).max(120);
const currency = z
    .string()
    .trim()
    .transform((value) => value.toUpperCase())
    .pipe(z.string().regex(/^[A-Z]{3}$/));
const isoDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((value) => !Number.isNaN(Date.parse(`${value}T00:00:00Z`)));

/** "ES91 2100 0418 4502 0005 1332" -> "ES9121000418450200051332". */
export function normalizeIban(raw: string): string {
    return raw.replace(/[\s-]/g, "").toUpperCase();
}

/** A tax id as it is compared: uppercased, without spaces, dots or dashes, and without a leading "ES" country prefix written twice. */
export function normalizeTaxId(raw: string): string {
    return raw.replace(/[\s.\-/]/g, "").toUpperCase();
}

export const ACCOUNT_KINDS = ["checking", "savings", "card", "cash", "investment", "loan", "other"] as const;
export const CATEGORY_KINDS = ["expense", "income", "both"] as const;
export const MOVEMENT_TYPES = ["income", "expense", "transfer"] as const;
export const PAYMENT_METHODS = ["", "card", "bank_transfer", "bizum", "paypal", "cash", "direct_debit", "other"] as const;
export const CONTACT_METHOD_KINDS = ["iban", "us_ach", "clabe", "uk_account", "bizum", "zelle", "venmo", "cash_app", "paypal", "other"] as const;
/** Every kind of rule, for the rule form. */
export const RULE_MATCHES = RULE_KINDS;

export const accountInput = z.object({
    id: uuid.optional(),
    name,
    kind: z.enum(ACCOUNT_KINDS),
    bankName: text(80).default(""),
    iban: text(42).transform(normalizeIban).pipe(z.string().regex(/^([A-Z]{2}\d{2}[A-Z0-9]{8,30})?$/)).default(""),
    cardLast4: text(4).pipe(z.string().regex(/^(\d{4})?$/)).default(""),
    currency,
    openingBalanceCents: z.number().int().min(-MAX_CENTS).max(MAX_CENTS).default(0)
});
export type AccountInput = z.infer<typeof accountInput>;

export const categoryInput = z.object({
    id: uuid.optional(),
    name: z.string().trim().min(1).max(60),
    kind: z.enum(CATEGORY_KINDS),
    color: text(16).pipe(z.string().regex(/^(#[0-9a-fA-F]{6})?$/)).default("")
});
export type CategoryInput = z.infer<typeof categoryInput>;

export const contactInput = z.object({
    id: uuid.optional(),
    name,
    taxId: text(20).transform(normalizeTaxId).default(""),
    email: text(200).pipe(z.union([z.literal(""), z.string().email()])).transform((value) => value.toLowerCase()).default(""),
    phone: text(40).default(""),
    notes: text(2000).default("")
});
export type ContactInput = z.infer<typeof contactInput>;

export const contactAliasInput = z.object({ contactId: uuid, alias: z.string().trim().min(2).max(120) });

export const contactMergeInput = z.object({ keepId: uuid, mergeId: uuid }).refine((value) => value.keepId !== value.mergeId);

export const settingsInput = z.object({
    mode: z.enum(["personal", "business"]),
    currency
});
export type SettingsInput = z.infer<typeof settingsInput>;

export const costCenterInput = z.object({
    id: uuid.optional(),
    name: z.string().trim().min(1).max(80),
    code: text(20).default("")
});

export const movementInput = z.object({
    id: uuid.optional(),
    accountId: uuid.nullable(),
    costCenterId: uuid.nullable().default(null),
    type: z.enum(MOVEMENT_TYPES),
    amountCents: z.number().int().min(1).max(MAX_CENTS),
    currency,
    date: isoDay,
    concept: z.string().trim().min(1).max(300),
    notes: text(2000).default(""),
    method: z.enum(PAYMENT_METHODS).default(""),
    categoryId: uuid.nullable().default(null),
    contactId: uuid.nullable().default(null)
});
export type MovementInput = z.infer<typeof movementInput>;

export const removeInput = z.object({ id: uuid });

export const movementListInput = z.object({
    search: text(120).default(""),
    accountId: uuid.nullable().default(null),
    categoryId: uuid.nullable().default(null),
    type: z.enum(MOVEMENT_TYPES).nullable().default(null),
    from: isoDay.nullable().default(null),
    to: isoDay.nullable().default(null),
    /** Only the movements somebody flagged to look at again. */
    flagged: z.boolean().default(false),
    /** The last row of the previous page, for keyset paging. */
    cursor: z.object({ date: isoDay, id: uuid }).nullable().default(null),
    limit: z.number().int().min(1).max(200).default(50)
});
export type MovementListInput = z.infer<typeof movementListInput>;

const ruleBound = z.number().int().min(0).max(MAX_CENTS).nullable().default(null);

/**
 * A typed rule: who, a concept, a word in the description, or only an amount;
 * any of them narrowed to an amount range and to money in or out. Text is
 * needed for every kind but amount, and amount needs at least one end.
 */
export const ruleInput = z
    .object({
        id: uuid.optional(),
        matchType: z.enum(RULE_KINDS),
        matchValue: text(120).default(""),
        minCents: ruleBound,
        maxCents: ruleBound,
        direction: z.enum(RULE_DIRECTIONS).default("any"),
        categoryId: uuid
    })
    .superRefine((rule, context) => {
        if (rule.matchType !== "amount" && rule.matchValue.length < 2) context.addIssue({ code: "custom", path: ["matchValue"], message: "rules.invalid.text" });
        if (rule.matchType === "amount" && rule.minCents === null && rule.maxCents === null) context.addIssue({ code: "custom", path: ["minCents"], message: "rules.invalid.amount" });
        if (rule.minCents !== null && rule.maxCents !== null && rule.minCents > rule.maxCents) context.addIssue({ code: "custom", path: ["maxCents"], message: "rules.invalid.range" });
    })
    .transform((rule) => (rule.matchType === "amount" ? { ...rule, matchValue: "" } : rule));
export type RuleInput = z.infer<typeof ruleInput>;

/** Two movements to pair as one transfer between the shelf's own accounts. */
export const pairInput = z.object({ firstId: uuid, secondId: uuid }).refine((pair) => pair.firstId !== pair.secondId, { path: ["secondId"] });
export const pairCandidatesInput = z.object({ movementId: uuid });

export const bulkCategorizeInput = z.object({ ids: z.array(uuid).min(1).max(500), categoryId: uuid.nullable() });

/** What an export takes: the list's own filters, without paging. */
export const exportInput = movementListInput.omit({ cursor: true, limit: true });
export type ExportInput = z.infer<typeof exportInput>;

export const recategorizeInput = z.object({ movementId: uuid, categoryId: uuid.nullable(), remember: z.boolean().default(false) });

export const IMPORT_FORMATS = ["auto", "caixabank", "revolut", "ofx", "qif", "camt", "csv"] as const;

export const importInput = z.object({
    accountId: uuid,
    format: z.enum(IMPORT_FORMATS).default("auto"),
    fileName: text(200).default(""),
    /** The statement's text, as the browser read it. Spreadsheets are saved as CSV first. */
    content: z.string().min(1).max(5_000_000)
});
export type ImportInput = z.infer<typeof importInput>;

export const connectBankInput = z.object({
    /** A SimpleFIN setup token, as the bridge shows it. */
    token: z.string().trim().min(16).max(4000),
    label: text(80).default("")
});

/** The instance's Enable Banking application, pasted once by an administrator and sealed on the server. */
export const providerAppInput = z.object({
    provider: z.literal("enable_banking"),
    applicationId: z.string().trim().uuid(),
    privateKey: z.string().trim().max(16_000).refine(looksLikePrivateKey)
});
export type ProviderAppInput = z.infer<typeof providerAppInput>;

/** The instance's PayPal partner credentials, pasted once by an administrator and sealed on the server. */
export const paypalPartnerInput = z.object({
    clientId: z.string().trim().min(10).max(200).regex(/^[A-Za-z0-9_-]+$/),
    secret: z.string().trim().min(10).max(200).regex(/^[A-Za-z0-9_-]+$/),
    partnerMerchantId: z.string().trim().toUpperCase().regex(PAYPAL_PAYER_ID),
    environment: z.enum(["live", "sandbox"]).default("live"),
    /** The partner's BN code, when PayPal gave one. */
    attributionId: z.string().trim().max(127).regex(/^[A-Za-z0-9_.-]*$/).default("")
});
export type PayPalPartnerInput = z.infer<typeof paypalPartnerInput>;

/** Connect PayPal through the partner consent page; with `connectionId`, new consent for that connection. */
export const paypalPartnerStartInput = z.object({ label: text(80).default(""), connectionId: uuid.nullable().default(null) });

export const providerOnlyInput = z.object({ provider: z.enum(PROVIDERS_WITH_APP) });

export const bankListInput = z.object({ country: z.enum(ENABLE_BANKING_COUNTRIES) });

export const enableBankingStartInput = z.object({
    country: z.enum(ENABLE_BANKING_COUNTRIES),
    bankName: z.string().trim().min(1).max(200),
    label: text(80).default(""),
    /** The connection being renewed; null for a new one. */
    connectionId: uuid.nullable().default(null)
});

/** A PayPal account, by the REST app that belongs to it; with `connectionId`, new credentials for that connection. */
export const paypalConnectInput = z.object({
    label: text(80).default(""),
    clientId: z.string().trim().min(10).max(200).regex(/^[A-Za-z0-9_-]+$/),
    secret: z.string().trim().min(10).max(200).regex(/^[A-Za-z0-9_-]+$/),
    environment: z.enum(["live", "sandbox"]).default("live"),
    connectionId: uuid.nullable().default(null)
});

export const subscriptionInput = z.object({
    id: uuid.optional(),
    name: z.string().trim().min(1).max(120),
    priceCents: z.number().int().min(0).max(MAX_CENTS),
    currency,
    cycle: z.enum(CYCLES),
    nextBilling: isoDay,
    startDate: isoDay.nullable().default(null),
    endDate: isoDay.nullable().default(null),
    accountId: uuid.nullable().default(null),
    categoryId: uuid.nullable().default(null),
    contactId: uuid.nullable().default(null),
    note: text(2000).default("")
});
export type SubscriptionInput = z.infer<typeof subscriptionInput>;

/** A change of arrangement from a day on: the open one ends there and this one opens. */
export const arrangementInput = z
    .object({
        subscriptionId: uuid,
        fromDate: isoDay,
        state: z.enum(SUBSCRIPTION_STATES),
        actualPriceCents: z.number().int().min(0).max(MAX_CENTS).nullable().default(null),
        sharedPercent: z.number().int().min(1).max(100).nullable().default(null),
        sharedContactId: uuid.nullable().default(null)
    })
    .refine((value) => value.state !== "reduced_price" || value.actualPriceCents !== null, { path: ["actualPriceCents"] })
    .refine((value) => value.state !== "shared" || value.sharedPercent !== null, { path: ["sharedPercent"] });
export type ArrangementInput = z.infer<typeof arrangementInput>;

export const recurringDecisionInput = z.object({ id: uuid, decision: z.enum(["confirm", "dismiss", "subscribe"]) });

export const budgetInput = z.object({ id: uuid.optional(), categoryId: uuid, limitCents: z.number().int().min(1).max(MAX_CENTS), currency });

export const DEBT_KINDS = ["loan", "mortgage", "card", "installments", "personal", "other"] as const;

export const debtInput = z.object({
    id: uuid.optional(),
    name: z.string().trim().min(1).max(120),
    direction: z.enum(["owe", "owed"]),
    kind: z.enum(DEBT_KINDS),
    principalCents: z.number().int().min(1).max(MAX_CENTS),
    currency,
    /** Yearly interest in basis points: 4.5 % is 450. */
    annualRateBps: z.number().int().min(0).max(100_000).default(0),
    monthlyPaymentCents: z.number().int().min(0).max(MAX_CENTS).default(0),
    startDate: isoDay,
    contactId: uuid.nullable().default(null),
    note: text(2000).default("")
});
export type DebtInput = z.infer<typeof debtInput>;

export const debtPaymentInput = z.object({ debtId: uuid, amountCents: z.number().int().min(1).max(MAX_CENTS), date: isoDay });

export const goalInput = z.object({
    id: uuid.optional(),
    name: z.string().trim().min(1).max(120),
    targetCents: z.number().int().min(1).max(MAX_CENTS),
    currency,
    deadline: isoDay.nullable().default(null),
    reserved: z.boolean().default(false)
});
export type GoalInput = z.infer<typeof goalInput>;

export const contributionInput = z.object({ goalId: uuid, amountCents: z.number().int().min(-MAX_CENTS).max(MAX_CENTS).refine((value) => value !== 0), date: isoDay });

/** One purchase line's price: who sold it, what, how much, and every part of what it cost. */
export const priceInput = z
    .object({
        supplierName: text(160).default(""),
        supplierTaxId: text(32).transform(normalizeTaxId).default(""),
        description: z.string().trim().min(1).max(300),
        code: text(64).default(""),
        date: isoDay,
        currency,
        /** As invoiced, in the line's own unit: 2.5 (kg), 3 (boxes). */
        quantity: z.number().positive().max(1_000_000),
        unit: text(24).default(""),
        /** What one item holds when the unit is a box or a pack: "24 x 33 cl". */
        packSize: text(60).default(""),
        lineCents: z.number().int().min(0).max(MAX_CENTS),
        discountCents: z.number().int().min(0).max(MAX_CENTS).default(0),
        /** VAT in basis points: 21 % is 2100. */
        vatBps: z.number().int().min(0).max(10_000).default(0),
        includesVat: z.boolean().default(false),
        depositCents: z.number().int().min(0).max(MAX_CENTS).default(0),
        shippingCents: z.number().int().min(0).max(MAX_CENTS).default(0)
    })
    .refine((value) => value.supplierName !== "" || value.supplierTaxId !== "", { path: ["supplierName"] })
    .refine((value) => value.discountCents <= value.lineCents, { path: ["discountCents"] });
export type PriceInput = z.infer<typeof priceInput>;

export const priceListInput = z.object({
    view: z.enum(["attention", "all"]).default("attention"),
    search: text(120).default("")
});
export type PriceListInput = z.infer<typeof priceListInput>;

/** A person's answer to a price held for review: the guess was right, it is something new, or ignore it. */
export const priceReviewInput = z.object({ id: uuid, decision: z.enum(["same", "new", "dismiss"]) });

/** The rise that raises an alert, in basis points: 5 % is 500. */
export const priceThresholdInput = z.object({ thresholdBps: z.number().int().min(1).max(100_000) });

export const venueLinkInput = z.object({
    provider: z.string().regex(/^[a-z][a-z0-9-]{1,47}$/),
    venueId: z.string().trim().min(1).max(64),
    costCenterId: uuid.nullable().default(null),
    accountId: uuid.nullable().default(null)
});

const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
export const venueMetricsInput = z.object({ linkId: uuid, from: month, to: month }).refine((value) => value.from <= value.to, { path: ["to"] });

const positiveCents = z.number().int().min(1).max(MAX_CENTS);

/** A movement linked by hand to the period of a subscription it paid. */
export const chargeLinkInput = z.object({ subscriptionId: uuid, movementId: uuid });
export const chargeUnlinkInput = z.object({ subscriptionId: uuid, periodStart: isoDay });
export const chargeCandidatesInput = z.object({ subscriptionId: uuid, periodStart: isoDay });

/** One occurrence of a recurring movement skipped, moved or for another amount. */
export const exceptionInput = z
    .object({
        patternId: uuid,
        occurrence: isoDay,
        action: z.enum(["skip", "move", "amount"]),
        movedTo: isoDay.nullable().default(null),
        amountCents: positiveCents.nullable().default(null)
    })
    .refine((value) => value.action !== "move" || (value.movedTo !== null && value.movedTo !== value.occurrence), { path: ["movedTo"] })
    .refine((value) => value.action !== "amount" || value.amountCents !== null, { path: ["amountCents"] });
export type ExceptionInput = z.infer<typeof exceptionInput>;
export const exceptionRemoveInput = z.object({ patternId: uuid, occurrence: isoDay });

export const groupBudgetInput = z.object({ id: uuid.optional(), name, limitCents: positiveCents, currency, categoryIds: z.array(uuid).min(1).max(100) });
export type GroupBudgetInput = z.infer<typeof groupBudgetInput>;

/** A wish's address is optional; when given it must be a web address. */
const webUrl = z
    .string()
    .trim()
    .max(2000)
    .refine((value) => value === "" || /^https?:\/\/[^\s]+$/i.test(value), { message: "url" });

export const wishInput = z.object({ id: uuid.optional(), name, url: webUrl.default(""), targetCents: positiveCents.nullable().default(null), currency, priority: z.number().int().min(1).max(3).default(2), note: text(500).default("") });
export type WishInput = z.infer<typeof wishInput>;
export const wishPriceInput = z.object({ wishId: uuid, cents: positiveCents, seenOn: isoDay, store: text(120).default("") });
export type WishPriceInput = z.infer<typeof wishPriceInput>;
export const wishBoughtInput = z.object({ wishId: uuid, boughtOn: isoDay.nullable(), boughtCents: z.number().int().min(0).max(MAX_CENTS).nullable().default(null) });
export type WishBoughtInput = z.infer<typeof wishBoughtInput>;

export const ventureInput = z.object({ id: uuid.optional(), name, currency, note: text(500).default(""), closed: z.boolean().default(false) });
export type VentureInput = z.infer<typeof ventureInput>;
export const riskEntryInput = z.object({ ventureId: uuid, kind: z.enum(["invest", "return", "value"]), amountCents: z.number().int().min(0).max(MAX_CENTS), date: isoDay });
export type RiskEntryInput = z.infer<typeof riskEntryInput>;

export const extraRemoveInput = z.object({ kind: z.enum(["group", "wish", "venture"]), id: uuid });

export const periodsInput = z.object({ granularity: z.enum(["month", "quarter", "year"]).default("month") });

/** The PDF report covers whole periods between two months, at most five years. */
export const reportInput = z
    .object({ from: month, to: month })
    .refine((value) => value.from <= value.to, { path: ["to"] })
    .refine((value) => Number(value.to.slice(0, 4)) * 12 + Number(value.to.slice(5)) - (Number(value.from.slice(0, 4)) * 12 + Number(value.from.slice(5))) < 60, { path: ["from"] });

export const historyInput = z.object({ before: z.object({ at: z.string().min(10).max(40), id: uuid }).nullable().default(null) });

// Balances, flags, splits and notes on a movement ------------------------------

export const snapshotInput = z.object({ accountId: uuid, day: isoDay, balanceCents: z.number().int().min(-MAX_CENTS).max(MAX_CENTS) });
export const balanceHistoryInput = z.object({ accountId: uuid });
export const adjustInput = z.object({ snapshotId: uuid });
export const flagInput = z.object({ id: uuid, flagged: z.boolean(), note: text(300).default("") });
export const splitInput = z.object({
    movementId: uuid,
    parts: z
        .array(z.object({ amountCents: positiveCents, categoryId: uuid.nullable().default(null), concept: text(300).default("") }))
        .min(2)
        .max(20)
});
export type SplitInput = z.infer<typeof splitInput>;
export const movementIdInput = z.object({ movementId: uuid });
export const noteLinkInput = z.object({ movementId: uuid, noteId: z.string().trim().min(1).max(64) });
export const noteSearchInput = z.object({ query: text(120).default("") });
export const noteCreateInput = z.object({ movementId: uuid, title: z.string().trim().min(1).max(200), body: text(20_000).default("") });

// Payments still to make or collect, groups, installments -------------------

export const pendingInput = z.object({
    id: uuid.optional(),
    direction: z.enum(["in", "out"]),
    concept: z.string().trim().min(1).max(300),
    amountCents: positiveCents,
    currency,
    dueOn: isoDay.nullable().default(null),
    contactId: uuid.nullable().default(null),
    groupId: uuid.nullable().default(null),
    note: text(1000).default("")
});
export type PendingInput = z.infer<typeof pendingInput>;
export const pendingStepInput = z.object({ pendingId: uuid, amountCents: positiveCents, paidOn: isoDay, movementId: uuid.nullable().default(null) });
export const pendingStatusInput = z.object({ id: uuid, status: z.enum(["open", "canceled"]) });
export const pendingCandidatesInput = z.object({ pendingId: uuid });
export const paymentGroupInput = z.object({ id: uuid.optional(), name, currency, note: text(1000).default(""), closed: z.boolean().default(false) });
export type PaymentGroupInput = z.infer<typeof paymentGroupInput>;
export const providerInput = z.object({
    id: uuid.optional(),
    name,
    limitCents: positiveCents.nullable().default(null),
    currency,
    maxInstallments: z.number().int().min(2).max(120).nullable().default(null),
    minPurchaseCents: positiveCents.nullable().default(null)
});
export type ProviderInput = z.infer<typeof providerInput>;
export const installmentPlanInput = z.object({
    id: uuid.optional(),
    providerId: uuid,
    concept: z.string().trim().min(1).max(300),
    totalCents: positiveCents,
    feeCents: z.number().int().min(0).max(MAX_CENTS).default(0),
    installments: z.number().int().min(1).max(120),
    paidCount: z.number().int().min(0).max(120).default(0),
    cycle: z.enum(INSTALLMENT_CYCLES).default("monthly"),
    firstDue: isoDay
}).refine((value) => value.paidCount <= value.installments, { path: ["paidCount"] });
export type InstallmentPlanInput = z.infer<typeof installmentPlanInput>;
export const paymentRemoveInput = z.object({ kind: z.enum(["pending", "group", "provider", "plan", "method"]), id: uuid });
export const contactMethodInput = z.object({ contactId: uuid, kind: z.enum(CONTACT_METHOD_KINDS), value: z.string().trim().min(2).max(120), label: text(80).default("") });
export type ContactMethodInput = z.infer<typeof contactMethodInput>;

// Recurring schedule options, wishes ----------------------------------------

export const recurringOptionsInput = z.object({ id: uuid, businessDay: z.enum(BUSINESS_DAY_RULES), passThrough: z.boolean() });

// Invoices -------------------------------------------------------------------

export const INVOICE_DIRECTIONS = ["receivable", "payable"] as const;
export type InvoiceDirection = (typeof INVOICE_DIRECTIONS)[number];
export const INVOICE_STEP_STATUSES = ["pending", "in_progress", "done"] as const;

/** A line of an issued invoice: quantity times unit price, before VAT. */
export const invoiceItemInput = z.object({
    description: z.string().trim().min(1).max(300),
    quantity: z.number().positive().max(1_000_000),
    unitCents: z.number().int().min(0).max(MAX_CENTS)
});
export type InvoiceItemInput = z.infer<typeof invoiceItemInput>;

/**
 * An invoice, issued here (its lines and VAT make the total, worked out on
 * the server) or received (the total as printed). A payment reference is
 * kept as typed, upper case, so the movement that carries it matches.
 */
export const invoiceInput = z
    .object({
        id: uuid.optional(),
        source: z.enum(["issued", "received"]),
        number: text(60).default(""),
        alias: text(120).default(""),
        senderName: text(160).default(""),
        senderTaxId: text(32).transform(normalizeTaxId).default(""),
        recipientName: text(160).default(""),
        recipientTaxId: text(32).transform(normalizeTaxId).default(""),
        currency,
        items: z.array(invoiceItemInput).max(200).default([]),
        taxBps: z.number().int().min(0).max(10_000).nullable().default(null),
        amountCents: z.number().int().min(0).max(MAX_CENTS).nullable().default(null),
        direction: z.enum(INVOICE_DIRECTIONS).nullable().default(null),
        contactId: uuid.nullable().default(null),
        paymentRef: text(64)
            .transform((value) => value.toUpperCase())
            .refine((value) => value === "" || /^[A-Z0-9][A-Z0-9._/-]{3,63}$/.test(value))
            .default(""),
        issuedOn: isoDay,
        dueOn: isoDay.nullable().default(null),
        folderId: uuid.nullable().default(null),
        pendingId: uuid.nullable().default(null),
        notes: text(4000).default("")
    })
    .refine((value) => value.senderName !== "" || value.recipientName !== "", { path: ["senderName"] })
    .refine((value) => (value.source === "issued" ? value.items.length > 0 || value.amountCents !== null : value.amountCents !== null), { path: ["amountCents"] })
    .refine((value) => value.dueOn === null || value.dueOn >= value.issuedOn, { path: ["dueOn"] });
export type InvoiceInput = z.infer<typeof invoiceInput>;

export const invoiceListInput = z.object({
    folderId: uuid.nullable().default(null),
    view: z.enum(["all", "owed", "paid", "documents"]).default("all"),
    search: text(120).default("")
});
export type InvoiceListInput = z.infer<typeof invoiceListInput>;

export const invoiceFolderInput = z.object({ id: uuid.optional(), name, parentId: uuid.nullable().default(null) });
export type InvoiceFolderInput = z.infer<typeof invoiceFolderInput>;
export const invoiceMoveInput = z.object({ ids: z.array(uuid).min(1).max(500), folderId: uuid.nullable() });

export const invoiceBatchInput = z.object({
    direction: z.enum(INVOICE_DIRECTIONS),
    contactId: uuid.nullable().default(null),
    reference: text(64)
        .transform((value) => value.toUpperCase())
        .refine((value) => value === "" || /^[A-Z0-9][A-Z0-9._/-]{3,63}$/.test(value))
        .default(""),
    note: text(500).default(""),
    invoiceIds: z.array(uuid).min(1).max(200)
});
export type InvoiceBatchInput = z.infer<typeof invoiceBatchInput>;
export const invoiceBatchMembersInput = z.object({ batchId: uuid, invoiceIds: z.array(uuid).min(1).max(200) });

/** Settle by a movement, by hand on a day, or undo a settlement. */
export const invoiceSettleInput = z.discriminatedUnion("action", [
    z.object({ action: z.literal("movement"), kind: z.enum(["invoice", "batch"]), id: uuid, movementId: uuid }),
    z.object({ action: z.literal("manual"), id: uuid, paidOn: isoDay }),
    z.object({ action: z.literal("undo"), kind: z.enum(["invoice", "batch"]), id: uuid })
]);
export type InvoiceSettleInput = z.infer<typeof invoiceSettleInput>;
export const invoiceCandidatesInput = z.object({ kind: z.enum(["invoice", "batch"]), id: uuid, search: text(120).default("") });

export const invoiceStepInput = z.object({
    id: uuid.optional(),
    invoiceId: uuid,
    label: z.string().trim().min(1).max(200),
    status: z.enum(INVOICE_STEP_STATUSES).default("pending"),
    happenedOn: isoDay.nullable().default(null),
    note: text(1000).default(""),
    movementId: uuid.nullable().default(null)
});
export type InvoiceStepInput = z.infer<typeof invoiceStepInput>;
export const invoiceStepMoveInput = z.object({ id: uuid, by: z.union([z.literal(-1), z.literal(1)]) });

/** Lines read from a purchase document, confirmed by a person, recorded as prices. */
export const documentPricesInput = z.object({ lines: z.array(priceInput).min(1).max(200) });
