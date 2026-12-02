/**
 * Bank connections on a shelf. A SimpleFIN setup token is claimed once for its
 * access address, which is sealed with the host's master key and kept in
 * Finance's own table - never `.env`, never shown again. Syncing reads the
 * last 90 days of every account the bridge holds, makes a Finance account for
 * one it has not seen, and stores the new movements through the same path a
 * statement import takes (deduplicated, filed, paired).
 *
 * Every address is reached through the host's guarded fetch: public addresses
 * only, one hop, a bounded answer. A failure is stored on the connection in a
 * sentence the screen shows; the provider's own words are logged, not shown.
 *
 * Server-only.
 */

import { storeLines } from "./import";
import { cents, financeDb } from "./db";
import { host } from "@polaris/app-host";
import { FinanceRefusal } from "./errors";
import { isUniqueViolation } from "./setup";
import type { FinanceActor } from "./access";
import type { BankConnectionView } from "../model/views";
import { claimUrlFromToken, parseSimpleFinAccounts, splitAccessUrl, type RemoteAccount } from "../model/banking";

const SYNC_DAYS = 90;
const MAX_ANSWER_BYTES = 20_000_000;
const TIMEOUT_MS = 30_000;

interface ConnectionRow {
    id: string;
    provider: BankConnectionView["provider"];
    label: string;
    status: BankConnectionView["status"];
    last_sync_at: Date | null;
    last_error: string;
    accounts: unknown;
}

export async function listConnections(actor: FinanceActor): Promise<BankConnectionView[]> {
    const db = await financeDb();
    const rows = await db.query<ConnectionRow>(
        `SELECT c.id::text AS id, c.provider, c.label, c.status, c.last_sync_at, c.last_error,
                (SELECT COUNT(*) FROM bank_link l WHERE l.connection_id = c.id) AS accounts
           FROM bank_connection c WHERE c.shelf_key = $1 ORDER BY c.created_at LIMIT 100`,
        actor.shelf.key
    );
    return rows.map((row) => ({
        id: row.id,
        provider: row.provider,
        label: row.label,
        status: row.status,
        lastSyncAt: row.last_sync_at ? new Date(row.last_sync_at).toISOString() : null,
        lastError: row.last_error,
        accounts: cents(row.accounts)
    }));
}

async function readJson(response: Response): Promise<unknown> {
    const bytes = await host.safeFetch.readCapped(response as never, MAX_ANSWER_BYTES);
    if (!bytes) throw new FinanceRefusal("banking.tooLarge");
    return JSON.parse(new TextDecoder().decode(bytes));
}

/** Claims a SimpleFIN setup token and keeps the sealed access address. */
export async function connectSimpleFin(actor: FinanceActor, token: string, label: string): Promise<string> {
    const claim = claimUrlFromToken(token);
    if (!claim) throw new FinanceRefusal("banking.badToken");
    let access: string;
    try {
        const response = await host.safeFetch.configuredRequest(claim, { method: "POST", headers: { "content-length": "0" }, timeoutMs: TIMEOUT_MS }, { allowPrivate: false });
        if (response.status === 403) throw new FinanceRefusal("banking.tokenUsed");
        if (!response.ok) throw new FinanceRefusal("banking.claimFailed");
        const bytes = await host.safeFetch.readCapped(response as never, 4096);
        access = new TextDecoder().decode(bytes ?? new Uint8Array()).trim();
    } catch (caught) {
        if (caught instanceof FinanceRefusal) throw caught;
        console.error("polaris: finance could not claim a SimpleFIN token:", caught);
        throw new FinanceRefusal("banking.claimFailed");
    }
    if (!splitAccessUrl(access)) throw new FinanceRefusal("banking.claimFailed");
    const sealed = await host.appSecrets.seal(access);
    const db = await financeDb();
    const [row] = await db.query<{ id: string }>(
        `INSERT INTO bank_connection (shelf_key, provider, label, secret_cipher, secret_nonce, secret_key_id, created_by)
         VALUES ($1, 'simplefin', $2, $3, $4, $5, $6::uuid) RETURNING id::text AS id`,
        actor.shelf.key,
        label || "SimpleFIN",
        Buffer.from(sealed.encryptedSecret),
        Buffer.from(sealed.secretNonce),
        sealed.secretKeyId,
        actor.user.id
    );
    return row!.id;
}

export async function removeConnection(actor: FinanceActor, id: string): Promise<void> {
    const db = await financeDb();
    // Its movements and accounts stay: they are the books now, not the connection's.
    const count = cents(await db.execute("DELETE FROM bank_connection WHERE id = $1::uuid AND shelf_key = $2", id, actor.shelf.key));
    if (count === 0) throw new FinanceRefusal("errors.notFound");
}

async function fetchSimpleFin(access: string, now: Date): Promise<{ accounts: RemoteAccount[]; errors: string[] }> {
    const split = splitAccessUrl(access);
    if (!split) throw new FinanceRefusal("banking.reconnectNeeded");
    const start = Math.floor(now.getTime() / 1000) - SYNC_DAYS * 86_400;
    const response = await host.safeFetch.configuredRequest(`${split.base}/accounts?start-date=${start}`, { headers: { authorization: split.authorization, accept: "application/json" }, timeoutMs: TIMEOUT_MS }, { allowPrivate: false });
    if (response.status === 401 || response.status === 403) throw new FinanceRefusal("banking.reconnectNeeded");
    if (!response.ok) throw new FinanceRefusal("banking.syncFailed");
    return parseSimpleFinAccounts(await readJson(response));
}

/** The Finance account a remote one feeds, made the first time it is seen. */
async function accountFor(actor: FinanceActor, connectionId: string, remote: RemoteAccount, fallbackCurrency: string): Promise<{ id: string; currency: string }> {
    const db = await financeDb();
    const [linked] = await db.query<{ id: string; currency: string }>(
        `SELECT a.id::text AS id, a.currency FROM bank_link l JOIN account a ON a.id = l.account_id
          WHERE l.connection_id = $1::uuid AND l.remote_id = $2 AND a.shelf_key = $3`,
        connectionId,
        remote.id,
        actor.shelf.key
    );
    if (linked) return linked;
    const base = (remote.institution ? `${remote.institution} ${remote.name}` : remote.name).slice(0, 110);
    let made: { id: string; currency: string } | undefined;
    for (let attempt = 0; !made && attempt < 5; attempt++) {
        const name = attempt === 0 ? base : `${base} (${attempt + 1})`;
        try {
            [made] = await db.query<{ id: string; currency: string }>(
                "INSERT INTO account (shelf_key, name, kind, bank_name, currency) VALUES ($1, $2, 'checking', $3, $4) RETURNING id::text AS id, currency",
                actor.shelf.key,
                name,
                remote.institution.slice(0, 80),
                remote.currency || fallbackCurrency
            );
        } catch (caught) {
            if (!isUniqueViolation(caught)) throw caught;
        }
    }
    if (!made) throw new FinanceRefusal("errors.duplicateName");
    await db.execute("INSERT INTO bank_link (connection_id, remote_id, account_id, remote_name) VALUES ($1::uuid, $2, $3::uuid, $4) ON CONFLICT DO NOTHING", connectionId, remote.id, made.id, remote.name.slice(0, 120));
    return made;
}

/** Reads the connection's accounts and stores what is new. Answers how many movements were added. */
export async function syncConnection(actor: FinanceActor, id: string, now = new Date()): Promise<{ added: number; accounts: number }> {
    const db = await financeDb();
    const [row] = await db.query<{ provider: string; secret_cipher: Buffer | null; secret_nonce: Buffer | null; secret_key_id: string }>(
        "SELECT provider, secret_cipher, secret_nonce, secret_key_id FROM bank_connection WHERE id = $1::uuid AND shelf_key = $2",
        id,
        actor.shelf.key
    );
    if (!row) throw new FinanceRefusal("errors.notFound");
    if (row.provider !== "simplefin") throw new FinanceRefusal("banking.unavailable");
    const fail = async (key: "banking.reconnectNeeded" | "banking.syncFailed") => {
        const status = key === "banking.reconnectNeeded" ? "reconnect" : "error";
        await db.execute("UPDATE bank_connection SET status = $3, last_error = $4 WHERE id = $1::uuid AND shelf_key = $2", id, actor.shelf.key, status, key);
        throw new FinanceRefusal(key);
    };
    const access =
        row.secret_cipher && row.secret_nonce
            ? await host.appSecrets.open({ encryptedSecret: new Uint8Array(row.secret_cipher), secretNonce: new Uint8Array(row.secret_nonce), secretKeyId: row.secret_key_id })
            : null;
    if (!access) return fail("banking.reconnectNeeded");
    let answer: { accounts: RemoteAccount[]; errors: string[] };
    try {
        answer = await fetchSimpleFin(access, now);
    } catch (caught) {
        if (caught instanceof FinanceRefusal && caught.key === "banking.reconnectNeeded") return fail("banking.reconnectNeeded");
        console.error("polaris: a finance bank sync failed:", caught);
        return fail("banking.syncFailed");
    }
    if (answer.errors.length) console.warn("polaris: the bank bridge reported:", answer.errors.join(" | "));
    const [settings] = await db.query<{ currency: string }>("SELECT currency FROM settings WHERE shelf_key = $1", actor.shelf.key);
    let added = 0;
    for (const remote of answer.accounts) {
        const account = await accountFor(actor, id, remote, settings?.currency?.trim() || "EUR");
        const result = await storeLines(actor, account, { format: "simplefin", lines: remote.lines, skipped: 0, failed: 0 }, {
            fileName: remote.name,
            source: "bank",
            // The bridge's balance is as of the sync.
            closing: remote.balanceCents === null ? null : { day: new Date().toISOString().slice(0, 10), cents: remote.balanceCents }
        });
        added += result.added;
    }
    await db.execute("UPDATE bank_connection SET status = 'active', last_error = '', last_sync_at = now() WHERE id = $1::uuid AND shelf_key = $2", id, actor.shelf.key);
    return { added, accounts: answer.accounts.length };
}
