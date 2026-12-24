/**
 * Bank connections as Finance offers them, and what a provider's answer means
 * as movements. Nothing here needs a value from `.env`: a provider whose
 * credential is not there is switched off, and the screen says what it needs.
 *
 * - SimpleFIN Bridge: the person pastes a setup token from their bridge; it is
 *   claimed once for an access address, sealed and kept. Works end to end.
 * - Enable Banking (European banks) and PayPal: reached through an
 *   application the shelf sets up once - an Enable Banking application id and
 *   its private key, a PayPal REST app's client id and secret - pasted on the
 *   Bank connections screen and sealed. Until then the provider is shown
 *   switched off, with what it needs. Enable Banking then sends the person to
 *   their bank and back (`ENABLE_BANKING_CALLBACK_PATH`); PayPal reads the
 *   account the app belongs to.
 *
 * Pure and client-safe.
 */

import type { StatementLine } from "./statements";
import { decimalCents } from "./statement-formats";

export const BANK_PROVIDERS = ["simplefin", "enable_banking", "paypal"] as const;
export type BankProvider = (typeof BANK_PROVIDERS)[number];


/**
 * A SimpleFIN setup token is the claim address in base64. Only an https
 * address is accepted; the server checks again that it is public before it is
 * reached.
 */
export function claimUrlFromToken(token: string): string | null {
    const compact = token.replace(/\s/g, "");
    if (!/^[A-Za-z0-9+/_-]+=*$/.test(compact) || compact.length > 2000) return null;
    let decoded: string;
    try {
        decoded = atob(compact.replace(/-/g, "+").replace(/_/g, "/"));
    } catch {
        return null;
    }
    try {
        const url = new URL(decoded.trim());
        return url.protocol === "https:" && !url.username && !url.password ? url.href : null;
    } catch {
        return null;
    }
}

/**
 * The access address a claim answers with carries its credential
 * (`https://user:pass@host/simplefin`); fetch refuses an address with one, so
 * it is split into the address and a Basic authorization.
 */
export function splitAccessUrl(access: string): { base: string; authorization: string } | null {
    try {
        const url = new URL(access.trim());
        if (url.protocol !== "https:" || !url.username) return null;
        const authorization = `Basic ${btoa(`${decodeURIComponent(url.username)}:${decodeURIComponent(url.password)}`)}`;
        url.username = "";
        url.password = "";
        return { base: url.href.replace(/\/+$/, ""), authorization };
    } catch {
        return null;
    }
}

export interface RemoteAccount {
    readonly id: string;
    readonly name: string;
    readonly institution: string;
    readonly currency: string;
    readonly balanceCents: number | null;
    readonly lines: readonly StatementLine[];
}

interface SimpleFinTransaction {
    id?: unknown;
    posted?: unknown;
    transacted_at?: unknown;
    amount?: unknown;
    description?: unknown;
    payee?: unknown;
    pending?: unknown;
}

interface SimpleFinAccount {
    id?: unknown;
    name?: unknown;
    currency?: unknown;
    balance?: unknown;
    org?: { name?: unknown; domain?: unknown };
    transactions?: unknown;
}

const text = (value: unknown) => (typeof value === "string" ? value.trim() : typeof value === "number" ? String(value) : "");

/** A SimpleFIN `/accounts` answer as accounts with their movements; pending ones wait until they post. */
export function parseSimpleFinAccounts(body: unknown): { accounts: RemoteAccount[]; errors: string[] } {
    const root = (body ?? {}) as { accounts?: unknown; errors?: unknown };
    const errors = Array.isArray(root.errors) ? root.errors.map(text).filter(Boolean).slice(0, 5) : [];
    const accounts: RemoteAccount[] = [];
    for (const raw of Array.isArray(root.accounts) ? (root.accounts as SimpleFinAccount[]) : []) {
        const id = text(raw.id);
        if (!id) continue;
        // A custom currency is a URL; only an ISO code is a currency Finance keeps.
        const currency = /^[A-Z]{3}$/.test(text(raw.currency).toUpperCase()) ? text(raw.currency).toUpperCase() : "";
        const lines: StatementLine[] = [];
        for (const item of Array.isArray(raw.transactions) ? (raw.transactions as SimpleFinTransaction[]) : []) {
            if (item.pending === true) continue;
            const signed = decimalCents(text(item.amount));
            const posted = Number(item.posted ?? item.transacted_at);
            if (signed === null || !Number.isFinite(posted) || posted <= 0) continue;
            const concept = [text(item.payee), text(item.description)].filter((part, index, all) => part && all.indexOf(part) === index).join(" - ");
            lines.push({
                type: signed < 0 ? "expense" : "income",
                transferDirection: null,
                amountCents: Math.abs(signed),
                currency,
                date: new Date(posted * 1000).toISOString().slice(0, 10),
                concept: concept || "Movement",
                method: "",
                balanceCents: null,
                reference: text(item.id).slice(0, 200)
            });
        }
        accounts.push({ id, name: text(raw.name) || id, institution: text(raw.org?.name), currency, balanceCents: decimalCents(text(raw.balance)), lines });
    }
    return { accounts, errors };
}
/**
 * Providers reached through one application for the whole instance, set up by
 * an administrator (its credentials pasted once, sealed). PayPal is not one:
 * a PayPal app reads only its own account, so its credentials are the
 * connection's.
 */
export const PROVIDERS_WITH_APP = ["enable_banking"] as const;
export type ProviderWithApp = (typeof PROVIDERS_WITH_APP)[number];

export function needsApp(provider: BankProvider): provider is ProviderWithApp {
    return (PROVIDERS_WITH_APP as readonly string[]).includes(provider);
}

/** A PayPal REST app's credentials: the PayPal account a connection reads. */
export interface PayPalCredential {
    readonly clientId: string;
    readonly secret: string;
}

/** A connection's sealed PayPal credential once opened, or null when it is not one. */
export function readPayPalCredential(opened: string): PayPalCredential | null {
    try {
        const value = JSON.parse(opened) as Partial<PayPalCredential> | null;
        return value && typeof value.clientId === "string" && value.clientId && typeof value.secret === "string" && value.secret ? { clientId: value.clientId, secret: value.secret } : null;
    } catch {
        return null;
    }
}

/** Where an administrator sets up the instance's providers: Finance's settings in Management. */
export const FINANCE_ADMIN_SETTINGS_HREF = "/admin/apps/finance/settings";

/** Where Enable Banking sends the person back after their bank, under the Polaris address. */
export const ENABLE_BANKING_CALLBACK_PATH = "/api/finance/banking/callback";
export const ENABLE_BANKING_API = "https://api.enablebanking.com";

/** The countries Enable Banking reaches banks in (the EEA and the UK), for the bank picker. */
export const ENABLE_BANKING_COUNTRIES = [
    "AT", "BE", "BG", "CY", "CZ", "DE", "DK", "EE", "ES", "FI", "FR", "GB", "GR", "HR", "HU", "IE", "IS", "IT", "LI", "LT", "LU", "LV", "MT", "NL", "NO", "PL", "PT", "RO", "SE", "SI", "SK"
] as const;

/** The longest consent Finance asks a bank for; a bank may allow less. */
export const MAX_CONSENT_DAYS = 180;

/** A PEM private key as pasted: one RSA or PKCS#8 block, nothing else. The server reads it with the real parser. */
export function looksLikePrivateKey(pem: string): boolean {
    const label = "(RSA )?PRIVATE KEY";
    return new RegExp(`^-{5}BEGIN ${label}-{5}\\s+[A-Za-z0-9+/=\\s]+-{5}END ${label}-{5}$`).test(pem.trim());
}

export interface EnableBankingAccount {
    /** What the API is called with; it changes with every new sign-in. */
    readonly uid: string;
    /** What stays the same across sign-ins, so a renewed connection feeds the same Finance account. */
    readonly remoteId: string;
    readonly name: string;
    readonly currency: string;
}

const isoCurrency = (value: unknown) => {
    const code = text(value).toUpperCase();
    return /^[A-Z]{3}$/.test(code) ? code : "";
};

/** The answer to `POST /sessions`: the session and the accounts the person shared. */
export function parseEnableBankingSession(body: unknown): { sessionId: string; accounts: EnableBankingAccount[] } | null {
    const root = (body ?? {}) as { session_id?: unknown; accounts?: unknown };
    const sessionId = text(root.session_id);
    if (!sessionId) return null;
    const accounts: EnableBankingAccount[] = [];
    for (const raw of Array.isArray(root.accounts) ? (root.accounts as Record<string, unknown>[]) : []) {
        const uid = text(raw.uid);
        if (!uid) continue;
        const iban = text((raw.account_id as { iban?: unknown } | undefined)?.iban);
        const hash = text(raw.identification_hash);
        const name = text(raw.name) || text(raw.product) || (iban ? `${iban.slice(0, 4)} ...${iban.slice(-4)}` : uid.slice(0, 8));
        accounts.push({ uid, remoteId: hash || iban || uid, name: name.slice(0, 120), currency: isoCurrency(raw.currency) });
    }
    return { sessionId, accounts };
}

interface EnableBankingTransaction {
    entry_reference?: unknown;
    transaction_id?: unknown;
    transaction_amount?: { amount?: unknown; currency?: unknown };
    credit_debit_indicator?: unknown;
    status?: unknown;
    booking_date?: unknown;
    value_date?: unknown;
    transaction_date?: unknown;
    remittance_information?: unknown;
    creditor?: { name?: unknown };
    debtor?: { name?: unknown };
}

/** One page of `GET /accounts/{uid}/transactions` as statement lines; pending ones wait until they are booked. */
export function parseEnableBankingTransactions(body: unknown): { lines: StatementLine[]; continuationKey: string | null } {
    const root = (body ?? {}) as { transactions?: unknown; continuation_key?: unknown };
    const lines: StatementLine[] = [];
    for (const item of Array.isArray(root.transactions) ? (root.transactions as EnableBankingTransaction[]) : []) {
        const status = text(item.status).toUpperCase();
        if (status === "PDNG" || status === "PENDING") continue;
        const amount = decimalCents(text(item.transaction_amount?.amount));
        const date = [item.booking_date, item.value_date, item.transaction_date].map(text).find((value) => /^\d{4}-\d{2}-\d{2}/.test(value))?.slice(0, 10);
        if (amount === null || !date) continue;
        const indicator = text(item.credit_debit_indicator).toUpperCase();
        // A debit is money out; a negative amount with no indicator is too.
        const out = indicator ? indicator === "DBIT" : amount < 0;
        const party = text(out ? item.creditor?.name : item.debtor?.name);
        const remittance = Array.isArray(item.remittance_information) ? item.remittance_information.map(text).filter(Boolean).join(" ") : text(item.remittance_information);
        const concept = [party, remittance].filter((part, index, all) => part && all.indexOf(part) === index).join(" - ");
        lines.push({
            type: out ? "expense" : "income",
            transferDirection: null,
            amountCents: Math.abs(amount),
            currency: isoCurrency(item.transaction_amount?.currency),
            date,
            concept: (concept || "Movement").slice(0, 500),
            method: "",
            balanceCents: null,
            reference: (text(item.entry_reference) || text(item.transaction_id)).slice(0, 200)
        });
    }
    const continuationKey = text(root.continuation_key);
    return { lines, continuationKey: continuationKey || null };
}

/** The balance to compare the books with: booked at the close of the day first, then the expected or available one. */
export function pickEnableBankingBalance(body: unknown): number | null {
    const balances = Array.isArray((body as { balances?: unknown } | null)?.balances) ? ((body as { balances: Record<string, unknown>[] }).balances) : [];
    for (const type of ["CLBD", "ITBD", "XPCD", "ITAV", "CLAV", "OPBD"]) {
        const found = balances.find((one) => text(one.balance_type).toUpperCase() === type);
        const cents = found ? decimalCents(text((found.balance_amount as { amount?: unknown } | undefined)?.amount)) : null;
        if (cents !== null) return cents;
    }
    return null;
}

/** A bank Enable Banking reaches, as the picker lists it. */
export interface BankChoice {
    readonly name: string;
    readonly country: string;
    /** The longest consent the bank gives, in days. */
    readonly maxConsentDays: number;
}

/** `GET /aspsps` as the banks of one country, by name. */
export function parseAspsps(body: unknown, country: string): BankChoice[] {
    const list = Array.isArray((body as { aspsps?: unknown } | null)?.aspsps) ? ((body as { aspsps: Record<string, unknown>[] }).aspsps) : [];
    const seen = new Set<string>();
    const banks: BankChoice[] = [];
    for (const raw of list) {
        const name = text(raw.name);
        if (!name || text(raw.country).toUpperCase() !== country || seen.has(name)) continue;
        seen.add(name);
        const seconds = Number(raw.maximum_consent_validity);
        const days = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds / 86_400) : MAX_CONSENT_DAYS;
        banks.push({ name, country, maxConsentDays: Math.max(1, Math.min(MAX_CONSENT_DAYS, days)) });
    }
    return banks.sort((a, b) => a.name.localeCompare(b.name));
}

export const PAYPAL_API = { live: "https://api-m.paypal.com", sandbox: "https://api-m.sandbox.paypal.com" } as const;

/** PayPal answers at most 31 days per search; the days to read, newest window last. */
export function paypalWindows(now: Date, days: number): { start: string; end: string }[] {
    const windows: { start: string; end: string }[] = [];
    const end = Math.floor(now.getTime() / 1000) * 1000;
    for (let from = end - days * 86_400_000; from < end; from += 30 * 86_400_000) {
        const to = Math.min(end, from + 30 * 86_400_000);
        windows.push({ start: new Date(from).toISOString().replace(/\.\d{3}Z$/, "Z"), end: new Date(to).toISOString().replace(/\.\d{3}Z$/, "Z") });
    }
    return windows;
}

interface PayPalDetail {
    transaction_info?: {
        transaction_id?: unknown;
        transaction_initiation_date?: unknown;
        transaction_amount?: { currency_code?: unknown; value?: unknown };
        fee_amount?: { currency_code?: unknown; value?: unknown };
        transaction_status?: unknown;
        transaction_subject?: unknown;
        transaction_note?: unknown;
    };
    payer_info?: { email_address?: unknown; payer_name?: { alternate_full_name?: unknown; full_name?: unknown } };
}

/**
 * One page of `GET /v1/reporting/transactions` as lines per currency. Only
 * completed movements count (S, and V for a payment later reversed - the
 * reversal is a movement of its own); the fee is a line of its own, so the
 * balance adds up.
 */
export function parsePayPalTransactions(body: unknown): { lines: StatementLine[]; totalPages: number } {
    const root = (body ?? {}) as { transaction_details?: unknown; total_pages?: unknown };
    const lines: StatementLine[] = [];
    for (const detail of Array.isArray(root.transaction_details) ? (root.transaction_details as PayPalDetail[]) : []) {
        const info = detail.transaction_info ?? {};
        const status = text(info.transaction_status).toUpperCase();
        if (status !== "S" && status !== "V") continue;
        const amount = decimalCents(text(info.transaction_amount?.value));
        const currency = isoCurrency(info.transaction_amount?.currency_code);
        const date = text(info.transaction_initiation_date).slice(0, 10);
        if (amount === null || amount === 0 || !currency || !/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
        const party = text(detail.payer_info?.payer_name?.alternate_full_name) || text(detail.payer_info?.payer_name?.full_name);
        const subject = text(info.transaction_subject) || text(info.transaction_note);
        const concept = [party, subject].filter((part, index, all) => part && all.indexOf(part) === index).join(" - ") || "PayPal";
        const id = text(info.transaction_id).slice(0, 180);
        const base = { transferDirection: null, currency, date, method: "paypal" as const, balanceCents: null };
        lines.push({ ...base, type: amount < 0 ? "expense" : "income", amountCents: Math.abs(amount), concept: concept.slice(0, 500), reference: id });
        const fee = decimalCents(text(info.fee_amount?.value));
        if (fee) lines.push({ ...base, type: fee < 0 ? "expense" : "income", amountCents: Math.abs(fee), concept: `PayPal fee - ${concept}`.slice(0, 500), reference: id ? `${id}:fee` : "" });
    }
    const pages = Number(root.total_pages);
    return { lines, totalPages: Number.isFinite(pages) && pages > 0 ? Math.floor(pages) : 1 };
}

/** `GET /v1/reporting/balances` as the balance in each currency. */
export function parsePayPalBalances(body: unknown): Map<string, number> {
    const list = Array.isArray((body as { balances?: unknown } | null)?.balances) ? ((body as { balances: Record<string, unknown>[] }).balances) : [];
    const balances = new Map<string, number>();
    for (const raw of list) {
        const currency = isoCurrency(raw.currency);
        const cents = decimalCents(text((raw.total_balance as { value?: unknown } | undefined)?.value));
        if (currency && cents !== null) balances.set(currency, cents);
    }
    return balances;
}

/** PayPal's lines and balances as one Finance account per currency. */
export function paypalAccounts(lines: readonly StatementLine[], balances: ReadonlyMap<string, number>): RemoteAccount[] {
    const currencies = new Set([...lines.map((line) => line.currency), ...balances.keys()]);
    return [...currencies].sort().map((currency) => ({
        id: currency,
        name: `PayPal ${currency}`,
        institution: "PayPal",
        currency,
        balanceCents: balances.get(currency) ?? null,
        lines: lines.filter((line) => line.currency === currency)
    }));
}
// --- PayPal partner mode ----------------------------------------------------
//
// An instance whose administrator holds PayPal partner access (approved for
// Partner Referrals) connects each person's PayPal through PayPal's own
// consent page instead of asking for their app. Sources, all on
// developer.paypal.com: the Partner Referrals v2 schema
// (api/partner-referrals/v2/schema.json), "Onboard sellers before payment"
// (docs/multiparty/seller-onboarding/before-payment/) and the
// PayPal-Auth-Assertion header (api/rest/requests/).

/** Where PayPal sends the person back after its consent page, under the Polaris address. */
export const PAYPAL_PARTNER_CALLBACK_PATH = "/api/finance/banking/paypal/callback";

/** The schema's limit on `partner_config_override.return_url`. */
export const PAYPAL_RETURN_URL_MAX = 127;

/** What the person is asked to let the instance read: the schema's REST third-party features. */
export const PAYPAL_PARTNER_FEATURES = ["ADVANCED_TRANSACTIONS_SEARCH", "PAYPAL_BALANCE"] as const;

/** The scope a granted Transaction Search shows on the seller's status (`oauth_third_party[].scopes`). */
export const PAYPAL_SEARCH_SCOPE = "https://uri.paypal.com/services/reporting/search/read";

/** A PayPal payer (merchant) id, as the schema writes it: `^[0-9A-Z]+$`, at most 20. */
export const PAYPAL_PAYER_ID = /^[0-9A-Z]{1,20}$/;

/** How Connect PayPal goes: through the instance's partner consent when it is set up, else with the person's own app. */
export function paypalConnectKind(partnerConfigured: boolean): "partner" | "own" {
    return partnerConfigured ? "partner" : "own";
}

const base64 = (text: string) => btoa(text);

/**
 * The `PayPal-Auth-Assertion` header that makes a partner call on a merchant's
 * behalf: an unsigned JWT, `{"alg":"none"}` . `{"iss": <partner client id>,
 * "payer_id": <merchant>}` . empty signature, each part Base64-encoded.
 */
export function paypalAuthAssertion(clientId: string, payerId: string): string {
    return `${base64(JSON.stringify({ alg: "none" }))}.${base64(JSON.stringify({ iss: clientId, payer_id: payerId }))}.`;
}

/** The Partner Referrals request: third-party API permissions for the features above, coming back to `returnUrl`. */
export function paypalReferralBody(trackingId: string, returnUrl: string): object {
    return {
        tracking_id: trackingId,
        partner_config_override: { return_url: returnUrl },
        operations: [
            {
                operation: "API_INTEGRATION",
                api_integration_preference: {
                    rest_api_integration: { integration_method: "PAYPAL", integration_type: "THIRD_PARTY", third_party_details: { features: [...PAYPAL_PARTNER_FEATURES] } }
                }
            }
        ],
        // As in PayPal's documented request; the person keeps their own account.
        products: ["EXPRESS_CHECKOUT"]
    };
}

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);

/** The consent page to send the person to (`links[rel=action_url]`), only on PayPal's own https host. */
export function paypalActionUrl(answer: unknown): string | null {
    const links = isObject(answer) && Array.isArray(answer.links) ? answer.links : [];
    for (const link of links) {
        if (!isObject(link) || link.rel !== "action_url" || typeof link.href !== "string") continue;
        try {
            const url = new URL(link.href);
            if (url.protocol === "https:" && (url.hostname === "paypal.com" || url.hostname.endsWith(".paypal.com"))) return url.toString();
        } catch {
            return null;
        }
    }
    return null;
}

/** The merchant a seller-status answer names, when it is a payer id. */
export function paypalMerchantId(answer: unknown): string | null {
    const id = isObject(answer) ? answer.merchant_id : null;
    return typeof id === "string" && PAYPAL_PAYER_ID.test(id) ? id : null;
}

/** Whether a seller's status shows Transaction Search granted to this partner's client. */
export function paypalGrantsSearch(answer: unknown, partnerClientId: string): boolean {
    const integrations = isObject(answer) && Array.isArray(answer.oauth_integrations) ? answer.oauth_integrations : [];
    return integrations.some(
        (integration) =>
            isObject(integration) &&
            Array.isArray(integration.oauth_third_party) &&
            integration.oauth_third_party.some(
                (grant) => isObject(grant) && grant.partner_client_id === partnerClientId && Array.isArray(grant.scopes) && grant.scopes.includes(PAYPAL_SEARCH_SCOPE)
            )
    );
}
