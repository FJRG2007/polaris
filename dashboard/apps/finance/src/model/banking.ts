/**
 * Bank connections as Finance offers them, and what a provider's answer means
 * as movements. Nothing here needs a value from `.env`: a provider whose
 * credential is not there is switched off, and the screen says what it needs.
 *
 * - SimpleFIN Bridge: the person pastes a setup token from their bridge; it is
 *   claimed once for an access address, sealed and kept. Works end to end.
 * - Enable Banking and PayPal: the source app reached them with an operator
 *   application (an Enable Banking app id and private key, a PayPal REST app);
 *   Finance lists them as not available yet rather than taking a credential it
 *   cannot use.
 *
 * Pure and client-safe.
 */

import type { StatementLine } from "./statements";
import { decimalCents } from "./statement-formats";

export const BANK_PROVIDERS = ["simplefin", "enable_banking", "paypal"] as const;
export type BankProvider = (typeof BANK_PROVIDERS)[number];

/** Whether Finance can connect a provider today. */
export const PROVIDER_AVAILABLE: Record<BankProvider, boolean> = { simplefin: true, enable_banking: false, paypal: false };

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
