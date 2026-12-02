/**
 * Enable Banking and PayPal.
 *
 * Enable Banking is reached through one application for the whole instance,
 * set up by an administrator in Management > Polaris apps > Finance > Settings
 * (`bank_instance_app`): its id and private key are checked with Enable
 * Banking, then sealed with the host's master key - never `.env`, never shown
 * again. Without it the provider is switched off for everybody, and the screen
 * says so. The person picks their bank, is sent to it, and comes back to
 * `ENABLE_BANKING_CALLBACK_PATH` with a code; the session it opens (and the
 * accounts they shared) is sealed on their connection.
 *
 * PayPal lets a REST app read only the PayPal account it belongs to (Log In
 * with PayPal grants identity, not transactions; reading other accounts needs
 * PayPal's partner program), so a PayPal app's client id and secret are the
 * person's own account: they are the connection's credential, checked and
 * sealed on the connection, one Finance account per currency.
 *
 * With PayPal partner access (`paypal_partner_app`, `0012`) set up by the
 * administrator, Connect PayPal instead sends the person through PayPal's
 * consent page (Partner Referrals, third-party Transaction Search and
 * balance); the connection keeps only the merchant id, and every call names
 * it with a `PayPal-Auth-Assertion`. Connections made with a person's own app
 * keep reading with it.
 *
 * Applications a shelf set up before this moved (`bank_provider_app`) are
 * carried over by migration 0011 and read here only while nothing newer is.
 *
 * Every call goes through the host's guarded fetch with a timeout and a byte
 * ceiling; a provider's own words are logged, never shown.
 *
 * Server-only.
 */

import { cents, financeDb } from "./db";
import { host } from "@polaris/app-host";
import { randomBytes } from "node:crypto";
import { FinanceRefusal } from "./errors";
import type { FinanceActor } from "./access";
import type { BankProviderAppView, PayPalPartnerView } from "../model/views";
import { enableBankingJwt, readPrivateKey } from "./enable-banking-jwt";
import * as model from "../model/banking";
import type { StatementLine } from "../model/statements";

const TIMEOUT_MS = 30_000;
const MAX_ANSWER_BYTES = 20_000_000;
/** How long a sign-in at the bank may take before its state is ignored. */
const AUTH_STATE_MINUTES = 60;
/** The most pages one account's movements are read in, per sync. */
const MAX_PAGES = 40;

interface EnableBankingSecret {
    readonly applicationId: string;
    readonly privateKey: string;
}

type PayPalSecret = model.PayPalCredential;

/** What a connection keeps sealed for Enable Banking: its session and the accounts it reads. */
export interface EnableBankingConnectionSecret {
    readonly sessionId: string;
    readonly accounts: readonly model.EnableBankingAccount[];
}

async function readJson(response: Response): Promise<unknown> {
    const bytes = await host.safeFetch.readCapped(response as never, MAX_ANSWER_BYTES);
    if (!bytes) throw new FinanceRefusal("banking.tooLarge");
    return JSON.parse(new TextDecoder().decode(bytes));
}

async function call(url: string, init: RequestInit): Promise<Response> {
    try {
        return await host.safeFetch.configuredRequest(url, { ...init, timeoutMs: TIMEOUT_MS }, { allowPrivate: false });
    } catch (caught) {
        console.error("polaris: finance could not reach a bank provider:", caught);
        throw new FinanceRefusal("banking.providerUnreachable");
    }
}

async function sealJson(value: object) {
    return host.appSecrets.seal(JSON.stringify(value));
}

async function openJson<T>(row: { secret_cipher: Buffer | null; secret_nonce: Buffer | null; secret_key_id: string } | undefined): Promise<T | null> {
    if (!row?.secret_cipher || !row.secret_nonce) return null;
    const opened = await host.appSecrets.open({ encryptedSecret: new Uint8Array(row.secret_cipher), secretNonce: new Uint8Array(row.secret_nonce), secretKeyId: row.secret_key_id });
    if (!opened) return null;
    try {
        return JSON.parse(opened) as T;
    } catch {
        return null;
    }
}

/** The address Enable Banking sends people back to, as the application must list it. */
export async function enableBankingRedirectUrl(): Promise<string> {
    return `${(await host.domainService.appBaseUrl()).replace(/\/+$/, "")}${model.ENABLE_BANKING_CALLBACK_PATH}`;
}

type SealedRow = { public_id: string; secret_cipher: Buffer | null; secret_nonce: Buffer | null; secret_key_id: string; updated_at: Date };

/**
 * The instance's application row, or - while none was ever kept there - the
 * first one a shelf set up before it moved. A removed one is a row with no
 * secret, so nothing older takes its place.
 */
async function instanceAppRow(provider: model.ProviderWithApp): Promise<SealedRow | null> {
    const db = await financeDb();
    const [row] = await db.query<SealedRow>("SELECT public_id, secret_cipher, secret_nonce, secret_key_id, updated_at FROM bank_instance_app WHERE provider = $1", provider);
    if (row) return row.secret_cipher && row.secret_nonce ? row : null;
    const [legacy] = await db.query<SealedRow>(
        "SELECT public_id, secret_cipher, secret_nonce, secret_key_id, updated_at FROM bank_provider_app WHERE provider = $1 ORDER BY updated_at LIMIT 1",
        provider
    );
    return legacy ?? null;
}

/** The instance's provider applications, as the administrator's page and the Bank connections screen show them. */
export async function readProviderApps(): Promise<BankProviderAppView[]> {
    return Promise.all(
        model.PROVIDERS_WITH_APP.map(async (provider) => {
            const row = await instanceAppRow(provider);
            return { provider, configured: Boolean(row), publicId: row?.public_id ?? "", updatedAt: row ? new Date(row.updated_at).toISOString() : null };
        })
    );
}

async function storeApp(userId: string, provider: model.ProviderWithApp, publicId: string, secret: object): Promise<void> {
    const sealed = await sealJson(secret);
    const db = await financeDb();
    await db.execute(
        `INSERT INTO bank_instance_app (provider, public_id, secret_cipher, secret_nonce, secret_key_id, updated_by)
         VALUES ($1, $2, $3, $4, $5, $6::uuid)
         ON CONFLICT (provider) DO UPDATE SET public_id = EXCLUDED.public_id, secret_cipher = EXCLUDED.secret_cipher,
                secret_nonce = EXCLUDED.secret_nonce, secret_key_id = EXCLUDED.secret_key_id, updated_by = EXCLUDED.updated_by, updated_at = now()`,
        provider,
        publicId,
        Buffer.from(sealed.encryptedSecret),
        Buffer.from(sealed.secretNonce),
        sealed.secretKeyId,
        userId
    );
    // Connections on every shelf that waited for the application can sync again.
    await db.execute("UPDATE bank_connection SET status = 'active', last_error = '' WHERE provider = $1 AND last_error = 'banking.appMissing'", provider);
}

async function openApp<T>(provider: model.ProviderWithApp): Promise<T | null> {
    return openJson<T>((await instanceAppRow(provider)) ?? undefined);
}

// --- Enable Banking -------------------------------------------------------

async function enableBankingCall(app: EnableBankingSecret, method: "GET" | "POST", path: string, body?: object): Promise<Response> {
    const key = readPrivateKey(app.privateKey);
    if (!key) throw new FinanceRefusal("banking.badKey");
    return call(`${model.ENABLE_BANKING_API}${path}`, {
        method,
        headers: { authorization: `Bearer ${enableBankingJwt(app.applicationId, key)}`, accept: "application/json", ...(body ? { "content-type": "application/json" } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {})
    });
}

async function requireEnableBanking(): Promise<EnableBankingSecret> {
    const app = await openApp<EnableBankingSecret>("enable_banking");
    if (!app) throw new FinanceRefusal("banking.appMissing");
    return app;
}

/** Checks the application with Enable Banking, then keeps it sealed for the whole instance. The caller is an administrator. */
export async function saveEnableBankingApp(userId: string, input: { applicationId: string; privateKey: string }): Promise<void> {
    if (!readPrivateKey(input.privateKey)) throw new FinanceRefusal("banking.badKey");
    const app: EnableBankingSecret = { applicationId: input.applicationId, privateKey: input.privateKey.trim() };
    const response = await enableBankingCall(app, "GET", "/application");
    if (response.status === 401 || response.status === 403 || response.status === 422) throw new FinanceRefusal("banking.appRejected");
    if (!response.ok) {
        console.error("polaris: Enable Banking answered an application check with", response.status);
        throw new FinanceRefusal("banking.providerUnreachable");
    }
    await storeApp(userId, "enable_banking", input.applicationId, app);
}

/** The banks Enable Banking reaches in a country. */
export async function listBanks(actor: FinanceActor, country: string): Promise<model.BankChoice[]> {
    const app = await requireEnableBanking();
    const psuType = actor.shelf.orgId ? "business" : "personal";
    const response = await enableBankingCall(app, "GET", `/aspsps?country=${encodeURIComponent(country)}&psu_type=${psuType}`);
    if (response.status === 401 || response.status === 403) throw new FinanceRefusal("banking.appRejected");
    if (!response.ok) throw new FinanceRefusal("banking.providerUnreachable");
    return model.parseAspsps(await readJson(response), country);
}

/**
 * Starts a sign-in at the person's bank: answers the bank's address to send
 * them to. The state that brings them back is single use and expires.
 */
export async function startEnableBanking(actor: FinanceActor, input: { country: string; bankName: string; label: string; connectionId: string | null }): Promise<string> {
    const banks = await listBanks(actor, input.country);
    const bank = banks.find((one) => one.name === input.bankName);
    if (!bank) throw new FinanceRefusal("banking.bankUnknown");
    const db = await financeDb();
    if (input.connectionId) {
        const [own] = await db.query<{ id: string }>("SELECT id::text AS id FROM bank_connection WHERE id = $1::uuid AND shelf_key = $2 AND provider = 'enable_banking'", input.connectionId, actor.shelf.key);
        if (!own) throw new FinanceRefusal("errors.notFound");
    }
    const app = await requireEnableBanking();
    const state = randomBytes(24).toString("base64url");
    const validUntil = new Date(Date.now() + bank.maxConsentDays * 86_400_000);
    // Old sign-ins nobody came back from are cleared as new ones start.
    await db.execute(`DELETE FROM bank_auth_state WHERE created_at < now() - interval '${AUTH_STATE_MINUTES} minutes'`);
    await db.execute(
        `INSERT INTO bank_auth_state (state, shelf_key, user_id, provider, bank_name, country, label, connection_id, valid_until)
         VALUES ($1, $2, $3::uuid, 'enable_banking', $4, $5, $6, $7::uuid, $8)`,
        state,
        actor.shelf.key,
        actor.user.id,
        bank.name,
        bank.country,
        input.label,
        input.connectionId,
        validUntil
    );
    const response = await enableBankingCall(app, "POST", "/auth", {
        access: { valid_until: validUntil.toISOString() },
        aspsp: { name: bank.name, country: bank.country },
        state,
        redirect_url: await enableBankingRedirectUrl(),
        psu_type: actor.shelf.orgId ? "business" : "personal"
    });
    if (response.status === 401 || response.status === 403) throw new FinanceRefusal("banking.appRejected");
    if (!response.ok) {
        console.error("polaris: Enable Banking refused to start a sign-in:", response.status, new TextDecoder().decode((await host.safeFetch.readCapped(response as never, 4000)) ?? new Uint8Array()));
        throw new FinanceRefusal(response.status === 422 ? "banking.redirectRejected" : "banking.providerUnreachable");
    }
    const answer = (await readJson(response)) as { url?: unknown };
    const url = typeof answer.url === "string" ? answer.url : "";
    try {
        if (new URL(url).protocol !== "https:") throw new Error("not https");
    } catch {
        throw new FinanceRefusal("banking.providerUnreachable");
    }
    return url;
}

/**
 * The person is back from their bank: the code opens a session, sealed on a
 * new connection (or on the one being renewed). Answers the connection's id.
 */
export async function finishEnableBanking(actor: FinanceActor, state: string, code: string): Promise<string> {
    const db = await financeDb();
    const [pending] = await db.query<{ shelf_key: string; user_id: string; bank_name: string; label: string; connection_id: string | null; valid_until: Date }>(
        `DELETE FROM bank_auth_state WHERE state = $1 AND created_at > now() - interval '${AUTH_STATE_MINUTES} minutes'
         RETURNING shelf_key, user_id::text AS user_id, bank_name, label, connection_id::text AS connection_id, valid_until`,
        state
    );
    // A state from another person or another shelf is as good as none.
    if (!pending || pending.user_id !== actor.user.id || pending.shelf_key !== actor.shelf.key) throw new FinanceRefusal("banking.authExpired");
    const app = await requireEnableBanking();
    const response = await enableBankingCall(app, "POST", "/sessions", { code });
    if (!response.ok) {
        console.error("polaris: Enable Banking refused a sign-in code:", response.status);
        throw new FinanceRefusal("banking.authExpired");
    }
    const session = model.parseEnableBankingSession(await readJson(response));
    if (!session || session.accounts.length === 0) throw new FinanceRefusal("banking.noAccounts");
    const sealed = await sealJson({ sessionId: session.sessionId, accounts: session.accounts } satisfies EnableBankingConnectionSecret);
    const values = [Buffer.from(sealed.encryptedSecret), Buffer.from(sealed.secretNonce), sealed.secretKeyId, new Date(pending.valid_until)] as const;
    if (pending.connection_id) {
        const [renewed] = await db.query<{ id: string }>(
            `UPDATE bank_connection SET secret_cipher = $3, secret_nonce = $4, secret_key_id = $5, valid_until = $6, status = 'active', last_error = ''
              WHERE id = $1::uuid AND shelf_key = $2 RETURNING id::text AS id`,
            pending.connection_id,
            actor.shelf.key,
            ...values
        );
        if (renewed) return renewed.id;
    }
    const [made] = await db.query<{ id: string }>(
        `INSERT INTO bank_connection (shelf_key, provider, label, secret_cipher, secret_nonce, secret_key_id, valid_until, created_by)
         VALUES ($1, 'enable_banking', $2, $3, $4, $5, $6, $7::uuid) RETURNING id::text AS id`,
        actor.shelf.key,
        (pending.label || pending.bank_name).slice(0, 80),
        ...values,
        actor.user.id
    );
    return made!.id;
}

/** Every account of an Enable Banking connection, with the movements since `since` and its balance. */
export async function fetchEnableBanking(sealed: EnableBankingConnectionSecret, since: string): Promise<model.RemoteAccount[]> {
    const app = await requireEnableBanking();
    const accounts: model.RemoteAccount[] = [];
    for (const account of sealed.accounts) {
        const lines: StatementLine[] = [];
        let continuation: string | null = null;
        for (let page = 0; page < MAX_PAGES; page++) {
            const query = new URLSearchParams({ date_from: since });
            if (continuation) query.set("continuation_key", continuation);
            const response = await enableBankingCall(app, "GET", `/accounts/${encodeURIComponent(account.uid)}/transactions?${query}`);
            if (response.status === 401 || response.status === 403) throw new FinanceRefusal("banking.reconnectNeeded");
            if (!response.ok) throw new FinanceRefusal("banking.syncFailed");
            const answer = model.parseEnableBankingTransactions(await readJson(response));
            lines.push(...answer.lines);
            continuation = answer.continuationKey;
            if (!continuation) break;
        }
        let balanceCents: number | null = null;
        const balances = await enableBankingCall(app, "GET", `/accounts/${encodeURIComponent(account.uid)}/balances`);
        if (balances.ok) balanceCents = model.pickEnableBankingBalance(await readJson(balances));
        accounts.push({ id: account.remoteId, name: account.name, institution: "", currency: account.currency, balanceCents, lines });
    }
    return accounts;
}

// --- PayPal ----------------------------------------------------------------

async function paypalToken(app: { readonly clientId: string; readonly secret: string }, environment: "live" | "sandbox"): Promise<string> {
    const response = await call(`${model.PAYPAL_API[environment]}/v1/oauth2/token`, {
        method: "POST",
        headers: { authorization: `Basic ${Buffer.from(`${app.clientId}:${app.secret}`).toString("base64")}`, "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
        body: "grant_type=client_credentials"
    });
    if (response.status === 401 || response.status === 403) throw new FinanceRefusal("banking.paypalRejected");
    if (!response.ok) throw new FinanceRefusal("banking.providerUnreachable");
    const answer = (await readJson(response)) as { access_token?: unknown };
    if (typeof answer.access_token !== "string" || !answer.access_token) throw new FinanceRefusal("banking.paypalRejected");
    return answer.access_token;
}

/**
 * Connects the PayPal account a REST app belongs to: the app is checked with
 * PayPal, then sealed on the connection. With `connectionId` it replaces the
 * credential of that connection (a secret that was rotated or revoked).
 */
export async function connectPayPal(
    actor: FinanceActor,
    input: { label: string; clientId: string; secret: string; environment: "live" | "sandbox"; connectionId: string | null; }
): Promise<string> {
    const app: PayPalSecret = { clientId: input.clientId, secret: input.secret };
    await paypalToken(app, input.environment);
    const sealed = await sealJson(app);
    const values = [Buffer.from(sealed.encryptedSecret), Buffer.from(sealed.secretNonce), sealed.secretKeyId, input.environment] as const;
    const db = await financeDb();
    if (input.connectionId) {
        const [renewed] = await db.query<{ id: string; }>(
            `UPDATE bank_connection SET secret_cipher = $3, secret_nonce = $4, secret_key_id = $5, environment = $6, merchant_id = '', status = 'active', last_error = ''
              WHERE id = $1::uuid AND shelf_key = $2 AND provider = 'paypal' RETURNING id::text AS id`,
            input.connectionId,
            actor.shelf.key,
            ...values
        );
        if (!renewed) throw new FinanceRefusal("errors.notFound");
        return renewed.id;
    }
    const [existing] = await db.query<{ n: unknown; }>("SELECT COUNT(*) AS n FROM bank_connection WHERE shelf_key = $1 AND provider = 'paypal'", actor.shelf.key);
    if (cents(existing?.n) > 0) throw new FinanceRefusal("banking.paypalExists");
    const [made] = await db.query<{ id: string; }>(
        `INSERT INTO bank_connection (shelf_key, provider, label, secret_cipher, secret_nonce, secret_key_id, environment, created_by)
         VALUES ($1, 'paypal', $2, $3, $4, $5, $6, $7::uuid) RETURNING id::text AS id`,
        actor.shelf.key,
        input.label || "PayPal",
        ...values,
        actor.user.id
    );
    return made!.id;
}

/**
 * A PayPal connection's app: its own sealed credential, or - for one made
 * before credentials moved onto the connection - the app its shelf set up.
 */
export async function paypalCredential(
    shelfKey: string,
    sealed: string | null,
    environment: "live" | "sandbox"
): Promise<{ secret: PayPalSecret; environment: "live" | "sandbox" } | null> {
    if (sealed) {
        const secret = model.readPayPalCredential(sealed);
        return secret ? { secret, environment } : null;
    }
    const db = await financeDb();
    const [legacy] = await db.query<{ environment: "live" | "sandbox"; secret_cipher: Buffer; secret_nonce: Buffer; secret_key_id: string }>(
        "SELECT environment, secret_cipher, secret_nonce, secret_key_id FROM bank_provider_app WHERE shelf_key = $1 AND provider = 'paypal'",
        shelfKey
    );
    const secret = await openJson<PayPalSecret>(legacy);
    return secret && legacy ? { secret, environment: legacy.environment } : null;
}
/** The PayPal account's movements over the last `days` and its balance, one account per currency. */
export async function fetchPayPal(app: { secret: PayPalSecret; environment: "live" | "sandbox" }, days: number, now = new Date()): Promise<model.RemoteAccount[]> {
    const token = await paypalToken(app.secret, app.environment);
    // The app exists but was not given Transaction search in PayPal's dashboard: a 403.
    return readPayPal(model.PAYPAL_API[app.environment], { authorization: `Bearer ${token}`, accept: "application/json" }, days, now, "banking.paypalRejected", "banking.paypalNoSearch");
}

/** The movements of the last `days` and the balances, one account per currency, with `headers` naming whose. */
async function readPayPal(
    base: string,
    headers: Record<string, string>,
    days: number,
    now: Date,
    on401: "banking.paypalRejected" | "banking.paypalConsentRevoked",
    on403: "banking.paypalNoSearch" | "banking.paypalConsentRevoked"
): Promise<model.RemoteAccount[]> {
    const lines: StatementLine[] = [];
    for (const window of model.paypalWindows(now, days)) {
        for (let page = 1; page <= MAX_PAGES; page++) {
            const query = new URLSearchParams({ start_date: window.start, end_date: window.end, fields: "transaction_info,payer_info", page_size: "500", page: String(page) });
            const response = await call(`${base}/v1/reporting/transactions?${query}`, { headers });
            if (response.status === 401) throw new FinanceRefusal(on401);
            if (response.status === 403) throw new FinanceRefusal(on403);
            if (!response.ok) throw new FinanceRefusal("banking.syncFailed");
            const answer = model.parsePayPalTransactions(await readJson(response));
            lines.push(...answer.lines);
            if (page >= answer.totalPages) break;
        }
    }
    const balancesAnswer = await call(`${base}/v1/reporting/balances`, { headers });
    const balances = balancesAnswer.ok ? model.parsePayPalBalances(await readJson(balancesAnswer)) : new Map<string, number>();
    return model.paypalAccounts(lines, balances);
}

/** Switches a provider off for the whole instance. The row stays, with no secret, so nothing older is read in its place. The caller is an administrator. */
export async function removeProviderApp(userId: string, provider: model.ProviderWithApp): Promise<void> {
    if (!(await instanceAppRow(provider))) throw new FinanceRefusal("errors.notFound");
    const db = await financeDb();
    await db.execute(
        `INSERT INTO bank_instance_app (provider, public_id, secret_cipher, secret_nonce, secret_key_id, updated_by) VALUES ($1, '', NULL, NULL, '', $2::uuid)
         ON CONFLICT (provider) DO UPDATE SET public_id = '', secret_cipher = NULL, secret_nonce = NULL, secret_key_id = '', updated_by = EXCLUDED.updated_by, updated_at = now()`,
        provider,
        userId
    );
}
// --- PayPal partner mode ----------------------------------------------------

interface PayPalPartner {
    readonly clientId: string;
    readonly secret: string;
    readonly partnerMerchantId: string;
    readonly environment: "live" | "sandbox";
    readonly attributionId: string;
}

type PartnerRow = {
    client_id: string;
    partner_merchant_id: string;
    environment: "live" | "sandbox";
    attribution_id: string;
    secret_cipher: Buffer | null;
    secret_nonce: Buffer | null;
    secret_key_id: string;
    updated_at: Date;
};

async function partnerRow(): Promise<PartnerRow | null> {
    const db = await financeDb();
    const [row] = await db.query<PartnerRow>(
        "SELECT client_id, partner_merchant_id, environment, attribution_id, secret_cipher, secret_nonce, secret_key_id, updated_at FROM paypal_partner_app WHERE id = 1"
    );
    return row?.secret_cipher && row.secret_nonce ? row : null;
}

/** The instance's PayPal partner setup, as the administrator's page and the Bank connections screen show it. */
export async function readPayPalPartner(): Promise<PayPalPartnerView> {
    const row = await partnerRow();
    return row
        ? { configured: true, clientId: row.client_id, partnerMerchantId: row.partner_merchant_id, environment: row.environment, updatedAt: new Date(row.updated_at).toISOString() }
        : { configured: false, clientId: "", partnerMerchantId: "", environment: "live", updatedAt: null };
}

async function requirePartner(): Promise<PayPalPartner> {
    const row = await partnerRow();
    const opened = row ? await openJson<{ secret: string; }>(row) : null;
    if (!row || !opened || typeof opened.secret !== "string") throw new FinanceRefusal("banking.appMissing");
    return { clientId: row.client_id, secret: opened.secret, partnerMerchantId: row.partner_merchant_id, environment: row.environment, attributionId: row.attribution_id };
}

function partnerHeaders(partner: PayPalPartner, token: string, merchant?: string): Record<string, string> {
    const headers: Record<string, string> = { authorization: `Bearer ${token}`, accept: "application/json" };
    if (partner.attributionId) headers["paypal-partner-attribution-id"] = partner.attributionId;
    if (merchant) headers["paypal-auth-assertion"] = model.paypalAuthAssertion(partner.clientId, merchant);
    return headers;
}

/** The partner's token; a refusal is the administrator's to fix, never the person's. */
async function partnerToken(partner: PayPalPartner): Promise<string> {
    try {
        return await paypalToken(partner, partner.environment);
    } catch (caught) {
        if (caught instanceof FinanceRefusal && caught.key === "banking.paypalRejected") throw new FinanceRefusal("banking.appRejected");
        throw caught;
    }
}

/** Checks the partner credentials with PayPal, then keeps them sealed for the whole instance. The caller is an administrator. */
export async function savePayPalPartner(
    userId: string,
    input: { clientId: string; secret: string; partnerMerchantId: string; environment: "live" | "sandbox"; attributionId: string; }
): Promise<void> {
    await paypalToken({ clientId: input.clientId, secret: input.secret }, input.environment);
    const sealed = await sealJson({ secret: input.secret });
    const db = await financeDb();
    await db.execute(
        `INSERT INTO paypal_partner_app (id, client_id, partner_merchant_id, environment, attribution_id, secret_cipher, secret_nonce, secret_key_id, updated_by)
         VALUES (1, $1, $2, $3, $4, $5, $6, $7, $8::uuid)
         ON CONFLICT (id) DO UPDATE SET client_id = EXCLUDED.client_id, partner_merchant_id = EXCLUDED.partner_merchant_id, environment = EXCLUDED.environment,
                attribution_id = EXCLUDED.attribution_id, secret_cipher = EXCLUDED.secret_cipher, secret_nonce = EXCLUDED.secret_nonce,
                secret_key_id = EXCLUDED.secret_key_id, updated_by = EXCLUDED.updated_by, updated_at = now()`,
        input.clientId,
        input.partnerMerchantId,
        input.environment,
        input.attributionId,
        Buffer.from(sealed.encryptedSecret),
        Buffer.from(sealed.secretNonce),
        sealed.secretKeyId,
        userId
    );
    // Partner-mode connections on every shelf that waited for it can sync again.
    await db.execute("UPDATE bank_connection SET status = 'active', last_error = '' WHERE provider = 'paypal' AND merchant_id <> '' AND last_error IN ('banking.appMissing', 'banking.appRejected')");
}

/** Switches partner mode off: Connect PayPal asks for the person's own app again. The caller is an administrator. */
export async function removePayPalPartner(userId: string): Promise<void> {
    if (!(await partnerRow())) throw new FinanceRefusal("errors.notFound");
    const db = await financeDb();
    await db.execute(
        "UPDATE paypal_partner_app SET secret_cipher = NULL, secret_nonce = NULL, secret_key_id = '', updated_by = $1::uuid, updated_at = now() WHERE id = 1",
        userId
    );
}

/** The address PayPal sends people back to after its consent page. */
async function partnerReturnUrl(): Promise<string> {
    return `${(await host.domainService.appBaseUrl()).replace(/\/+$/, "")}${model.PAYPAL_PARTNER_CALLBACK_PATH}`;
}

/**
 * Starts PayPal's consent page for the shelf (a new connection, or new consent
 * for `connectionId`) and answers the address to send the person to.
 */
export async function startPayPalPartner(actor: FinanceActor, input: { label: string; connectionId: string | null; }): Promise<string> {
    const partner = await requirePartner();
    const db = await financeDb();
    if (input.connectionId) {
        const [own] = await db.query<{ id: string; }>("SELECT id::text AS id FROM bank_connection WHERE id = $1::uuid AND shelf_key = $2 AND provider = 'paypal'", input.connectionId, actor.shelf.key);
        if (!own) throw new FinanceRefusal("errors.notFound");
    } else {
        const [existing] = await db.query<{ n: unknown; }>("SELECT COUNT(*) AS n FROM bank_connection WHERE shelf_key = $1 AND provider = 'paypal'", actor.shelf.key);
        if (cents(existing?.n) > 0) throw new FinanceRefusal("banking.paypalExists");
    }
    const returnUrl = await partnerReturnUrl();
    if (returnUrl.length > model.PAYPAL_RETURN_URL_MAX) throw new FinanceRefusal("banking.paypalReturnTooLong");
    const trackingId = randomBytes(24).toString("hex");
    await db.execute("DELETE FROM paypal_partner_state WHERE created_at < now() - interval '1 day'");
    await db.execute(
        "INSERT INTO paypal_partner_state (tracking_id, shelf_key, user_id, label, connection_id) VALUES ($1, $2, $3::uuid, $4, $5::uuid)",
        trackingId,
        actor.shelf.key,
        actor.user.id,
        input.label,
        input.connectionId
    );
    const token = await partnerToken(partner);
    const response = await call(`${model.PAYPAL_API[partner.environment]}/v2/customer/partner-referrals`, {
        method: "POST",
        headers: { ...partnerHeaders(partner, token), "content-type": "application/json" },
        body: JSON.stringify(model.paypalReferralBody(trackingId, returnUrl))
    });
    if (response.status === 401 || response.status === 403) throw new FinanceRefusal("banking.appRejected");
    if (!response.ok) {
        console.error("polaris: PayPal refused a partner referral:", response.status);
        throw new FinanceRefusal("banking.providerUnreachable");
    }
    const url = model.paypalActionUrl(await readJson(response));
    if (!url) throw new FinanceRefusal("banking.providerUnreachable");
    return url;
}

/**
 * Where the person lands back from PayPal. The tracking id must be one this
 * person started on this shelf; the merchant is then asked of PayPal by that
 * tracking id - never read from the address - and kept only when its status
 * shows Transaction Search granted to this partner.
 */
export async function finishPayPalPartner(actor: FinanceActor, trackingId: string): Promise<string> {
    const db = await financeDb();
    const [pending] = await db.query<{ shelf_key: string; user_id: string; label: string; connection_id: string | null; }>(
        `DELETE FROM paypal_partner_state WHERE tracking_id = $1 AND created_at > now() - interval '${AUTH_STATE_MINUTES} minutes'
         RETURNING shelf_key, user_id::text AS user_id, label, connection_id::text AS connection_id`,
        trackingId
    );
    if (!pending || pending.user_id !== actor.user.id || pending.shelf_key !== actor.shelf.key) throw new FinanceRefusal("banking.authExpired");
    const partner = await requirePartner();
    const token = await partnerToken(partner);
    const base = `${model.PAYPAL_API[partner.environment]}/v1/customer/partners/${encodeURIComponent(partner.partnerMerchantId)}/merchant-integrations`;
    const found = await call(`${base}?${new URLSearchParams({ tracking_id: trackingId })}`, { headers: partnerHeaders(partner, token) });
    if (found.status === 404) throw new FinanceRefusal("banking.paypalNoConsent");
    if (!found.ok) throw new FinanceRefusal("banking.providerUnreachable");
    const merchant = model.paypalMerchantId(await readJson(found));
    if (!merchant) throw new FinanceRefusal("banking.paypalNoConsent");
    const status = await call(`${base}/${encodeURIComponent(merchant)}`, { headers: partnerHeaders(partner, token) });
    if (!status.ok) throw new FinanceRefusal("banking.providerUnreachable");
    if (!model.paypalGrantsSearch(await readJson(status), partner.clientId)) throw new FinanceRefusal("banking.paypalNoConsent");
    if (pending.connection_id) {
        const [renewed] = await db.query<{ id: string; }>(
            `UPDATE bank_connection SET merchant_id = $3, environment = $4, secret_cipher = NULL, secret_nonce = NULL, secret_key_id = '', status = 'active', last_error = ''
              WHERE id = $1::uuid AND shelf_key = $2 AND provider = 'paypal' RETURNING id::text AS id`,
            pending.connection_id,
            actor.shelf.key,
            merchant,
            partner.environment
        );
        if (renewed) return renewed.id;
    }
    const [made] = await db.query<{ id: string; }>(
        `INSERT INTO bank_connection (shelf_key, provider, label, merchant_id, environment, created_by)
         VALUES ($1, 'paypal', $2, $3, $4, $5::uuid) RETURNING id::text AS id`,
        actor.shelf.key,
        pending.label || "PayPal",
        merchant,
        partner.environment,
        actor.user.id
    );
    return made!.id;
}

/** A partner-mode connection's movements: the partner's token, on the merchant's behalf. A refusal there is consent taken back. */
export async function fetchPayPalPartner(merchant: string, days: number, now = new Date()): Promise<model.RemoteAccount[]> {
    const partner = await requirePartner();
    const token = await partnerToken(partner);
    return readPayPal(model.PAYPAL_API[partner.environment], partnerHeaders(partner, token, merchant), days, now, "banking.paypalConsentRevoked", "banking.paypalConsentRevoked");
}
