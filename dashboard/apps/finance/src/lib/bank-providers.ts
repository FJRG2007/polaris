/**
 * Enable Banking and PayPal, reached through an application the shelf sets up
 * once on the Bank connections screen. The application's credentials (an
 * Enable Banking application id and private key; a PayPal REST app's client id
 * and secret) are checked against the provider before they are kept, then
 * sealed with the host's master key in `bank_provider_app` - never `.env`,
 * never shown again. Without one the provider is switched off and the screen
 * says what it needs.
 *
 * Enable Banking: the person picks their bank, is sent to it, and comes back
 * to `ENABLE_BANKING_CALLBACK_PATH` with a code; the session it opens (and the
 * accounts they shared) is sealed on the connection. PayPal: the app reads the
 * PayPal account it belongs to, one Finance account per currency.
 *
 * Every call goes through the host's guarded fetch with a timeout and a byte
 * ceiling; a provider's own words are logged, never shown.
 *
 * Server-only.
 */

import { logChange } from "./history";
import { cents, financeDb } from "./db";
import { host } from "@polaris/app-host";
import { randomBytes } from "node:crypto";
import { FinanceRefusal } from "./errors";
import type { FinanceActor } from "./access";
import type { BankProviderAppView } from "../model/views";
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

interface PayPalSecret {
    readonly clientId: string;
    readonly secret: string;
}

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

export async function readProviderApps(actor: FinanceActor): Promise<BankProviderAppView[]> {
    const db = await financeDb();
    const rows = await db.query<{ provider: model.ProviderWithApp; public_id: string; environment: "live" | "sandbox"; updated_at: Date }>(
        "SELECT provider, public_id, environment, updated_at FROM bank_provider_app WHERE shelf_key = $1",
        actor.shelf.key
    );
    return model.PROVIDERS_WITH_APP.map((provider) => {
        const row = rows.find((one) => one.provider === provider);
        return { provider, configured: Boolean(row), publicId: row?.public_id ?? "", environment: row?.environment ?? "live", updatedAt: row ? new Date(row.updated_at).toISOString() : null };
    });
}

async function storeApp(actor: FinanceActor, provider: model.ProviderWithApp, publicId: string, environment: "live" | "sandbox", secret: object): Promise<void> {
    const sealed = await sealJson(secret);
    const db = await financeDb();
    await db.execute(
        `INSERT INTO bank_provider_app (shelf_key, provider, public_id, environment, secret_cipher, secret_nonce, secret_key_id, updated_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::uuid)
         ON CONFLICT (shelf_key, provider) DO UPDATE SET public_id = EXCLUDED.public_id, environment = EXCLUDED.environment, secret_cipher = EXCLUDED.secret_cipher,
                secret_nonce = EXCLUDED.secret_nonce, secret_key_id = EXCLUDED.secret_key_id, updated_by = EXCLUDED.updated_by, updated_at = now()`,
        actor.shelf.key,
        provider,
        publicId,
        environment,
        Buffer.from(sealed.encryptedSecret),
        Buffer.from(sealed.secretNonce),
        sealed.secretKeyId,
        actor.user.id
    );
    // Connections that waited for the application can sync again.
    await db.execute("UPDATE bank_connection SET status = 'active', last_error = '' WHERE shelf_key = $1 AND provider = $2 AND last_error = 'banking.appMissing'", actor.shelf.key, provider);
    await logChange(actor, "bank_app", null, "update", provider === "paypal" ? "PayPal" : "Enable Banking");
}

async function openApp<T>(shelfKey: string, provider: model.ProviderWithApp): Promise<{ secret: T; environment: "live" | "sandbox" } | null> {
    const db = await financeDb();
    const [row] = await db.query<{ environment: "live" | "sandbox"; secret_cipher: Buffer; secret_nonce: Buffer; secret_key_id: string }>(
        "SELECT environment, secret_cipher, secret_nonce, secret_key_id FROM bank_provider_app WHERE shelf_key = $1 AND provider = $2",
        shelfKey,
        provider
    );
    const secret = await openJson<T>(row);
    return secret && row ? { secret, environment: row.environment } : null;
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

async function requireEnableBanking(shelfKey: string): Promise<EnableBankingSecret> {
    const app = await openApp<EnableBankingSecret>(shelfKey, "enable_banking");
    if (!app) throw new FinanceRefusal("banking.appMissing");
    return app.secret;
}

/** Checks the application with Enable Banking, then keeps it sealed. */
export async function saveEnableBankingApp(actor: FinanceActor, input: { applicationId: string; privateKey: string }): Promise<void> {
    if (!readPrivateKey(input.privateKey)) throw new FinanceRefusal("banking.badKey");
    const app: EnableBankingSecret = { applicationId: input.applicationId, privateKey: input.privateKey.trim() };
    const response = await enableBankingCall(app, "GET", "/application");
    if (response.status === 401 || response.status === 403 || response.status === 422) throw new FinanceRefusal("banking.appRejected");
    if (!response.ok) {
        console.error("polaris: Enable Banking answered an application check with", response.status);
        throw new FinanceRefusal("banking.providerUnreachable");
    }
    await storeApp(actor, "enable_banking", input.applicationId, "live", app);
}

/** The banks Enable Banking reaches in a country. */
export async function listBanks(actor: FinanceActor, country: string): Promise<model.BankChoice[]> {
    const app = await requireEnableBanking(actor.shelf.key);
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
    const app = await requireEnableBanking(actor.shelf.key);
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
    const app = await requireEnableBanking(actor.shelf.key);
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
export async function fetchEnableBanking(shelfKey: string, sealed: EnableBankingConnectionSecret, since: string): Promise<model.RemoteAccount[]> {
    const app = await requireEnableBanking(shelfKey);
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

async function paypalToken(app: PayPalSecret, environment: "live" | "sandbox"): Promise<string> {
    const response = await call(`${model.PAYPAL_API[environment]}/v1/oauth2/token`, {
        method: "POST",
        headers: { authorization: `Basic ${Buffer.from(`${app.clientId}:${app.secret}`).toString("base64")}`, "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
        body: "grant_type=client_credentials"
    });
    if (response.status === 401 || response.status === 403) throw new FinanceRefusal("banking.appRejected");
    if (!response.ok) throw new FinanceRefusal("banking.providerUnreachable");
    const answer = (await readJson(response)) as { access_token?: unknown };
    if (typeof answer.access_token !== "string" || !answer.access_token) throw new FinanceRefusal("banking.appRejected");
    return answer.access_token;
}

/** Checks the app with PayPal, then keeps it sealed. */
export async function savePayPalApp(actor: FinanceActor, input: { clientId: string; secret: string; environment: "live" | "sandbox" }): Promise<void> {
    const app: PayPalSecret = { clientId: input.clientId, secret: input.secret };
    await paypalToken(app, input.environment);
    await storeApp(actor, "paypal", input.clientId, input.environment, app);
}

/** The PayPal connection: one per shelf, reading the account the app belongs to. */
export async function connectPayPal(actor: FinanceActor, label: string): Promise<string> {
    const app = await openApp<PayPalSecret>(actor.shelf.key, "paypal");
    if (!app) throw new FinanceRefusal("banking.appMissing");
    const db = await financeDb();
    const [existing] = await db.query<{ n: unknown }>("SELECT COUNT(*) AS n FROM bank_connection WHERE shelf_key = $1 AND provider = 'paypal'", actor.shelf.key);
    if (cents(existing?.n) > 0) throw new FinanceRefusal("banking.paypalExists");
    const [made] = await db.query<{ id: string }>(
        "INSERT INTO bank_connection (shelf_key, provider, label, created_by) VALUES ($1, 'paypal', $2, $3::uuid) RETURNING id::text AS id",
        actor.shelf.key,
        label || "PayPal",
        actor.user.id
    );
    return made!.id;
}

/** The PayPal account's movements over the last `days` and its balance, one account per currency. */
export async function fetchPayPal(shelfKey: string, days: number, now = new Date()): Promise<model.RemoteAccount[]> {
    const app = await openApp<PayPalSecret>(shelfKey, "paypal");
    if (!app) throw new FinanceRefusal("banking.appMissing");
    const token = await paypalToken(app.secret, app.environment);
    const base = model.PAYPAL_API[app.environment];
    const headers = { authorization: `Bearer ${token}`, accept: "application/json" };
    const lines: StatementLine[] = [];
    for (const window of model.paypalWindows(now, days)) {
        for (let page = 1; page <= MAX_PAGES; page++) {
            const query = new URLSearchParams({ start_date: window.start, end_date: window.end, fields: "transaction_info,payer_info", page_size: "500", page: String(page) });
            const response = await call(`${base}/v1/reporting/transactions?${query}`, { headers });
            if (response.status === 401 || response.status === 403) throw new FinanceRefusal("banking.appRejected");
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

export async function removeProviderApp(actor: FinanceActor, provider: model.ProviderWithApp): Promise<void> {
    const db = await financeDb();
    const count = cents(await db.execute("DELETE FROM bank_provider_app WHERE shelf_key = $1 AND provider = $2", actor.shelf.key, provider));
    if (count === 0) throw new FinanceRefusal("errors.notFound");
    await logChange(actor, "bank_app", null, "delete", provider === "paypal" ? "PayPal" : "Enable Banking");
}
