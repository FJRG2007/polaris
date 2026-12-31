/**
 * A site's payments, copied from its Stripe account every hour, so Analytics can put
 * what came in beside who came. Nothing is ever written to Stripe.
 *
 * A customer's email is kept only as the same one-way hash error reports know people by:
 * enough to recognize a visitor who gave that email, and no list of customers here.
 */

import * as stripe from "./stripe";
import { loadEnv } from "@polaris/config";
import { userKeyOf } from "@polaris/core";
import { Prisma, prisma } from "@polaris/db";
import { userHash } from "@/lib/telemetry/store";
import { decryptSecret, encryptSecret } from "@polaris/storage";

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
/** A little over the longest range Analytics opens on. */
const KEPT_DAYS = 400;
/** A bank payment can take days to go through, and is dated from when it started. */
const LATE_DAYS = 14;
/** Pages of older payments read in one pass; the rest wait for the next. */
const HISTORY_PAGES = 10;
/** Pages of anything newer. Past it the pass stops and starts there again. */
const RECENT_PAGES = 1000;
const SUBSCRIPTION_PAGES = 500;
const SOURCES_AT_ONCE = 3;

/** Running, or late with a payment and not given up on. */
const PAYING = new Set(["active", "past_due"]);

export type SourceProblem = stripe.StripeProblem | "tooMany" | "sealed";

export interface PaymentSource {
    readonly live: boolean;
    readonly keyTail: string;
    readonly lastSyncAt: string | null;
    readonly problem: SourceProblem | null;
    /** Older payments are still being read. */
    readonly reading: boolean;
}

const SOURCE_SELECT = {
    live: true,
    keyTail: true,
    lastSyncAt: true,
    lastDeepAt: true,
    problem: true,
    historyDone: true
} as const;

function toSource(
    row: Prisma.AnalyticsPaymentSourceGetPayload<{ select: typeof SOURCE_SELECT }>
): PaymentSource {
    return {
        live: row.live,
        keyTail: row.keyTail,
        lastSyncAt: row.lastSyncAt?.toISOString() ?? null,
        problem: row.problem as SourceProblem | null,
        reading: !row.historyDone
    };
}

export async function paymentSource(siteId: string): Promise<PaymentSource | null> {
    const row = await prisma.analyticsPaymentSource.findUnique({
        where: { siteId },
        select: SOURCE_SELECT
    });
    return row && toSource(row);
}

/** Try a key against everything it has to read, then keep it. A key for another account
 *  replaces what the last one brought. */
export async function connectPayments(siteId: string, key: string): Promise<void> {
    await stripe.charges(key, { limit: 1 });
    await stripe.subscriptions(key, { limit: 1 });
    const sealed = encryptSecret(key, loadEnv().POLARIS_MASTER_KEY);
    const data = {
        encryptedKey: sealed.ciphertext,
        keyNonce: sealed.nonce,
        keyKeyId: sealed.keyId ?? "",
        keyTail: key.slice(-4),
        live: key.startsWith("rk_live_"),
        lastSyncAt: null,
        lastDeepAt: null,
        problem: null,
        historyCursor: null,
        historyDone: false,
        connectedAt: new Date()
    };
    await prisma.$transaction([
        prisma.analyticsPayment.deleteMany({ where: { siteId } }),
        prisma.analyticsRecurringDay.deleteMany({ where: { siteId } }),
        prisma.analyticsPaymentSource.upsert({
            where: { siteId },
            create: { siteId, ...data },
            update: data
        })
    ]);
}

/** Forget the key and everything it brought. */
export async function disconnectPayments(siteId: string): Promise<void> {
    await prisma.$transaction([
        prisma.analyticsPaymentSource.deleteMany({ where: { siteId } }),
        prisma.analyticsPayment.deleteMany({ where: { siteId } }),
        prisma.analyticsRecurringDay.deleteMany({ where: { siteId } })
    ]);
}

// --- reading the account ----------------------------------------------------------

interface Source {
    readonly siteId: string;
    readonly connectedAt: Date;
    readonly lastSyncAt: Date | null;
    readonly lastDeepAt: Date | null;
    readonly historyCursor: string | null;
    readonly historyDone: boolean;
}

/** A moment as the columns hold it, whatever zone the database's own session is in. */
const utc = (at: Date) => Prisma.sql`(${at}::timestamptz AT TIME ZONE 'UTC')`;
const seconds = (ms: number) => Math.floor(ms / 1000);
const dayOf = (ms: number) => new Date(Math.floor(ms / DAY_MS) * DAY_MS);

/** Write charges as they stand now. One that failed or was never collected is left out,
 *  and nothing is written once the account they came from was disconnected or changed. */
async function keep(
    { siteId, connectedAt }: Source,
    charges: readonly stripe.StripeCharge[]
): Promise<void> {
    const rows = charges
        .filter((charge) => charge.status === "succeeded" && charge.captured)
        .map((charge) => {
            const who = userKeyOf({ email: charge.billing_details?.email || charge.receipt_email });
            return Prisma.sql`(
                ${siteId}::uuid, ${charge.id}::text, ${utc(new Date(charge.created * 1000))},
                ${charge.currency.toUpperCase()}::text,
                ${stripe.fromSmallest(charge.amount_captured, charge.currency)}::numeric,
                ${stripe.fromSmallest(charge.amount_refunded, charge.currency)}::numeric,
                ${who && userHash(who)}::text
            )`;
        });
    if (rows.length === 0) return;
    await prisma.$executeRaw(Prisma.sql`
        INSERT INTO "AnalyticsPayment" ("siteId", "id", "at", "currency", "amount", "refunded", "payerHash")
        SELECT * FROM (VALUES ${Prisma.join(rows)}) AS paid
        WHERE EXISTS (
            SELECT 1 FROM "AnalyticsPaymentSource"
            WHERE "siteId" = ${siteId}::uuid AND "connectedAt" = ${utc(connectedAt)}
        )
        ON CONFLICT ("siteId", "id") DO UPDATE
        SET "amount" = EXCLUDED."amount", "refunded" = EXCLUDED."refunded",
            "payerHash" = EXCLUDED."payerHash"
    `);
}

/** Everything charged or given back since a moment. False when there is still more. */
async function readRecent(key: string, source: Source, since: number): Promise<boolean> {
    const read = new Set<string>();
    let after: string | undefined;
    let more = true;
    for (let page = 0; more && page < RECENT_PAGES; page += 1) {
        const got = await stripe.charges(key, { since, after });
        await keep(source, got.items);
        for (const charge of got.items) read.add(charge.id);
        after = got.items.at(-1)?.id;
        more = got.more;
    }
    const complete = !more;
    after = undefined;
    more = true;
    for (let page = 0; more && page < RECENT_PAGES; page += 1) {
        const got = await stripe.refunds(key, { since, after });
        for (const { charge } of got.items) {
            if (!charge || read.has(charge)) continue;
            read.add(charge);
            await keep(source, [await stripe.charge(key, charge)]);
        }
        after = got.items.at(-1)?.id;
        more = got.more;
    }
    return complete && !more;
}

/** Older payments, a stretch at a time, back to what Analytics keeps. */
async function readHistory(key: string, source: Source, now: number): Promise<Partial<Source>> {
    if (source.historyDone) return {};
    const since = seconds(now - KEPT_DAYS * DAY_MS);
    let after = source.historyCursor ?? undefined;
    for (let page = 0; page < HISTORY_PAGES; page += 1) {
        const got = await stripe.charges(key, { since, after });
        await keep(source, got.items);
        after = got.items.at(-1)?.id ?? after;
        if (!got.more) return { historyDone: true, historyCursor: null };
    }
    return { historyCursor: after ?? null };
}

/** What the running subscriptions bring in a month, one row per currency for the day.
 *  False when the account has more of them than are read. */
async function readRecurring(key: string, siteId: string, now: number): Promise<boolean> {
    const totals = new Map<string, { amount: number; subscribers: number }>();
    let after: string | undefined;
    for (let page = 0; ; page += 1) {
        if (page === SUBSCRIPTION_PAGES) return false;
        const got = await stripe.subscriptions(key, { after });
        for (const subscription of got.items) {
            if (!PAYING.has(subscription.status)) continue;
            const items = [...subscription.items.data];
            let rest = Boolean(subscription.items.has_more) && items.length > 0;
            while (rest) {
                const next = await stripe.subscriptionItems(
                    key,
                    subscription.id,
                    items.at(-1)!.id
                );
                items.push(...next.items);
                rest = next.more;
            }
            const paid = new Map<string, number>();
            for (const item of items) {
                const amount = stripe.monthlyOf(item);
                const currency = item.price.currency.toUpperCase();
                if (amount > 0) paid.set(currency, (paid.get(currency) ?? 0) + amount);
            }
            for (const [currency, amount] of paid) {
                const total = totals.get(currency) ?? { amount: 0, subscribers: 0 };
                total.amount += amount;
                total.subscribers += 1;
                totals.set(currency, total);
            }
        }
        if (!got.more) break;
        after = got.items.at(-1)?.id;
    }
    const day = dayOf(now);
    await prisma.$transaction([
        prisma.analyticsRecurringDay.deleteMany({ where: { siteId, day } }),
        prisma.analyticsRecurringDay.createMany({
            data: [...totals].map(([currency, total]) => ({
                siteId,
                day,
                currency,
                amount: stripe.fromSmallest(Math.round(total.amount), currency),
                subscribers: total.subscribers
            }))
        })
    ]);
    return true;
}

/** Bring one site up to date. What went wrong is kept for its screen, never thrown. */
async function syncSource(siteId: string, now: number): Promise<SourceProblem | null> {
    const row = await prisma.analyticsPaymentSource.findUnique({ where: { siteId } });
    if (!row) return null;
    let problem: SourceProblem | null = null;
    let progress: Partial<Source> = {};
    try {
        const key = openKey(row);
        const deep = !row.lastDeepAt || now - row.lastDeepAt.getTime() >= DAY_MS;
        const last = row.lastSyncAt ?? row.connectedAt;
        // An hour over the last pass, so nothing falls between two; once a day, far enough
        // back to find the payments that took days to go through.
        const back = deep
            ? Math.min(last.getTime() - HOUR_MS, now - LATE_DAYS * DAY_MS)
            : last.getTime() - HOUR_MS;
        const complete = await readRecent(key, row, seconds(back));
        const whole = !deep || (await readRecurring(key, siteId, now));
        if (!complete || !whole) problem = "tooMany";
        progress = {
            ...(await readHistory(key, row, now)),
            lastSyncAt: new Date(now),
            ...(deep ? { lastDeepAt: new Date(now) } : {})
        };
    } catch (error) {
        if (error instanceof stripe.StripeError) problem = error.problem;
        else if (error instanceof SealedKeyError) problem = "sealed";
        else throw error;
    }
    // Only the connection that was read: one made meanwhile starts from nothing.
    await prisma.analyticsPaymentSource.updateMany({
        where: { siteId, connectedAt: row.connectedAt },
        data: { ...progress, problem }
    });
    return problem;
}

class SealedKeyError extends Error {}

function openKey(row: {
    encryptedKey: Uint8Array;
    keyNonce: Uint8Array;
    keyKeyId: string;
}): string {
    try {
        return decryptSecret(
            {
                ciphertext: Buffer.from(row.encryptedKey),
                nonce: Buffer.from(row.keyNonce),
                keyId: row.keyKeyId
            },
            loadEnv().POLARIS_MASTER_KEY
        );
    } catch {
        throw new SealedKeyError("The key cannot be opened");
    }
}

/** Read one site now, for whoever just connected it. */
export async function syncPayments(siteId: string, now = Date.now()): Promise<PaymentSource | null> {
    await syncSource(siteId, now);
    return paymentSource(siteId);
}

/** The hourly pass: every connected site, and what is past keeping goes. */
export async function syncAllPayments(now = Date.now()): Promise<{ read: number; failed: number }> {
    const sources = await prisma.analyticsPaymentSource.findMany({
        orderBy: { lastSyncAt: { sort: "asc", nulls: "first" } },
        select: { siteId: true }
    });
    let failed = 0;
    for (let at = 0; at < sources.length; at += SOURCES_AT_ONCE)
        await Promise.all(
            sources.slice(at, at + SOURCES_AT_ONCE).map(async ({ siteId }) => {
                const problem = await syncSource(siteId, now).catch((error: unknown) => {
                    console.error("polaris: a site's payments could not be read:", error);
                    return "unreachable" as const;
                });
                if (problem) failed += 1;
            })
        );
    const kept = new Date(now - KEPT_DAYS * DAY_MS);
    await prisma.analyticsPayment.deleteMany({ where: { at: { lt: kept } } });
    await prisma.analyticsRecurringDay.deleteMany({ where: { day: { lt: kept } } });
    return { read: sources.length, failed };
}

// --- what the screens show --------------------------------------------------------

export interface PaymentsReport {
    readonly source: PaymentSource;
    readonly totals: readonly {
        currency: string;
        /** What came in and stayed, as a decimal string. */
        total: string;
        refunded: string;
        payments: number;
    }[];
    /** A month's worth of the subscriptions running now, per currency. */
    readonly recurring: readonly { currency: string; amount: string; subscribers: number }[];
}

/** A window's payments, or null when the site has no Stripe account connected. */
export async function paymentsReport(
    siteId: string,
    from: number,
    to: number
): Promise<PaymentsReport | null> {
    const row = await prisma.analyticsPaymentSource.findUnique({
        where: { siteId },
        select: SOURCE_SELECT
    });
    if (!row) return null;
    const [totals, recurring] = await Promise.all([
        prisma.$queryRaw<PaymentsReport["totals"]>(Prisma.sql`
            SELECT currency, sum(amount - refunded)::text AS total, sum(refunded)::text AS refunded,
                   count(*)::int AS payments
            FROM "AnalyticsPayment"
            WHERE "siteId" = ${siteId}::uuid AND at >= ${utc(new Date(from))}
              AND at < ${utc(new Date(to))}
            GROUP BY currency ORDER BY payments DESC LIMIT 20
        `),
        // The day they were last counted, which has no row once nobody subscribes.
        row.lastDeepAt
            ? prisma.analyticsRecurringDay.findMany({
                  where: { siteId, day: dayOf(row.lastDeepAt.getTime()) },
                  orderBy: { subscribers: "desc" },
                  select: { currency: true, amount: true, subscribers: true }
              })
            : []
    ]);
    return {
        source: toSource(row),
        totals,
        recurring: recurring.map((row) => ({ ...row, amount: row.amount.toString() }))
    };
}

/** What the person with this email paid, in the shape a visitor's page shows. */
export async function paidBy(
    siteId: string,
    email: string | null
): Promise<{ currency: string; total: string; payments: number }[]> {
    const who = userKeyOf({ email });
    if (!who) return [];
    return prisma.$queryRaw(Prisma.sql`
        SELECT currency, sum(amount - refunded)::text AS total, count(*)::int AS payments
        FROM "AnalyticsPayment"
        WHERE "siteId" = ${siteId}::uuid AND "payerHash" = ${userHash(who)}
        GROUP BY currency ORDER BY payments DESC LIMIT 5
    `);
}
