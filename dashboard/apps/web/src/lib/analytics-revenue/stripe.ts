/**
 * What Analytics reads from a Stripe account: its charges, refunds and running
 * subscriptions. Read only, with a restricted key, over Stripe's public API.
 *
 * Fields and lists: https://docs.stripe.com/api/charges/list,
 * https://docs.stripe.com/api/refunds/list, https://docs.stripe.com/api/subscriptions/list.
 * Decimals: https://docs.stripe.com/currencies.
 */

import { z } from "zod";

const API = "https://api.stripe.com";
/** Pinned, so an account's own default version never changes what is read here. */
const API_VERSION = "2026-12-16.endive";
const TIMEOUT_MS = 20_000;
export const PAGE = 100;

/** Only a restricted key: a secret key could also charge and refund. */
export const stripeKeySchema = z
    .string()
    .trim()
    .regex(/^rk_(live|test)_[A-Za-z0-9]{10,250}$/);

export type StripeProblem = "key" | "permission" | "busy" | "unreachable";

export class StripeError extends Error {
    constructor(readonly problem: StripeProblem) {
        super(`Stripe: ${problem}`);
        this.name = "StripeError";
    }
}

const chargeSchema = z.object({
    id: z.string().min(1).max(255),
    created: z.number().int(),
    currency: z.string().min(1).max(10),
    amount_captured: z.number().int(),
    amount_refunded: z.number().int(),
    status: z.string(),
    captured: z.boolean(),
    receipt_email: z.string().nullish(),
    billing_details: z.object({ email: z.string().nullish() }).nullish()
});
export type StripeCharge = z.infer<typeof chargeSchema>;

const refundSchema = z.object({ id: z.string(), charge: z.string().nullish() });

const itemSchema = z.object({
    id: z.string(),
    quantity: z.number().nullish(),
    price: z.object({
        currency: z.string(),
        unit_amount_decimal: z.string().nullish(),
        recurring: z
            .object({
                interval: z.string(),
                interval_count: z.number().int().positive(),
                usage_type: z.string().nullish()
            })
            .nullish()
    })
});
export type StripeItem = z.infer<typeof itemSchema>;

const subscriptionSchema = z.object({
    id: z.string(),
    status: z.string(),
    items: z.object({ has_more: z.boolean().nullish(), data: z.array(itemSchema) })
});
export type StripeSubscription = z.infer<typeof subscriptionSchema>;

type Query = Readonly<Record<string, string | number | undefined>>;

async function get(key: string, path: string, query: Query = {}): Promise<unknown> {
    const url = new URL(path, API);
    for (const [name, value] of Object.entries(query))
        if (value !== undefined) url.searchParams.set(name, String(value));
    const response = await fetch(url, {
        headers: { Authorization: `Bearer ${key}`, "Stripe-Version": API_VERSION },
        redirect: "error",
        cache: "no-store",
        signal: AbortSignal.timeout(TIMEOUT_MS)
    }).catch(() => {
        throw new StripeError("unreachable");
    });
    if (response.ok)
        return response.json().catch(() => {
            throw new StripeError("unreachable");
        });
    await response.body?.cancel().catch(() => undefined);
    if (response.status === 401) throw new StripeError("key");
    if (response.status === 403) throw new StripeError("permission");
    throw new StripeError(response.status === 429 ? "busy" : "unreachable");
}

export interface Page<T> {
    readonly items: readonly T[];
    readonly more: boolean;
}

async function list<T extends { id: string }>(
    key: string,
    path: string,
    item: z.ZodType<T, z.ZodTypeDef, unknown>,
    query: Query
): Promise<Page<T>> {
    const answer = z
        .object({ data: z.array(item), has_more: z.boolean() })
        .safeParse(await get(key, path, { limit: PAGE, ...query }));
    if (!answer.success) throw new StripeError("unreachable");
    return { items: answer.data.data, more: answer.data.has_more && answer.data.data.length > 0 };
}

/** Charges, newest first. Times in epoch seconds. */
export const charges = (key: string, query: { since?: number; after?: string; limit?: number }) =>
    list(key, "/v1/charges", chargeSchema, {
        "created[gte]": query.since,
        starting_after: query.after,
        ...(query.limit ? { limit: query.limit } : {})
    });

export async function charge(key: string, id: string): Promise<StripeCharge> {
    const answer = chargeSchema.safeParse(await get(key, `/v1/charges/${encodeURIComponent(id)}`));
    if (!answer.success) throw new StripeError("unreachable");
    return answer.data;
}

export const refunds = (key: string, query: { since: number; after?: string }) =>
    list(key, "/v1/refunds", refundSchema, {
        "created[gte]": query.since,
        starting_after: query.after
    });

/** Subscriptions that have not been canceled. */
export const subscriptions = (key: string, query: { after?: string; limit?: number }) =>
    list(key, "/v1/subscriptions", subscriptionSchema, {
        starting_after: query.after,
        ...(query.limit ? { limit: query.limit } : {})
    });

/** What a subscription charges for past the items its own answer carried. */
export const subscriptionItems = (key: string, subscription: string, after: string) =>
    list(key, "/v1/subscription_items", itemSchema, { subscription, starting_after: after });

// --- amounts --------------------------------------------------------------------

const NO_DECIMALS = new Set(
    "bif clp djf gnf jpy kmf krw mga pyg rwf vnd vuv xaf xof xpf".split(" ")
);
/** ISO 4217 gives these a thousandth as their smallest unit. */
const THREE_DECIMALS = new Set("bhd jod kwd omr tnd".split(" "));

/** How many decimals Stripe counts a currency's amounts in. ISK and UGX have none of
 *  their own, and are still sent with two. */
export function decimalsOf(currency: string): number {
    const code = currency.toLowerCase();
    return NO_DECIMALS.has(code) ? 0 : THREE_DECIMALS.has(code) ? 3 : 2;
}

/** An amount in a currency's smallest unit, as a decimal string. */
export function fromSmallest(amount: number, currency: string): string {
    const decimals = decimalsOf(currency);
    const digits = String(Math.abs(Math.trunc(amount))).padStart(decimals + 1, "0");
    const whole = digits.slice(0, digits.length - decimals);
    const rest = decimals === 0 ? "" : `.${digits.slice(-decimals)}`;
    return `${amount < 0 ? "-" : ""}${whole}${rest}`;
}

/** How many of each interval fit in a month. */
const PER_MONTH: Readonly<Record<string, number>> = {
    day: 365 / 12,
    week: 365 / 7 / 12,
    month: 1,
    year: 1 / 12
};

/** What an item brings in a month, in its currency's smallest unit. Billing by use, or
 *  in tiers, has no amount until the bill, and counts nothing. */
export function monthlyOf(item: StripeItem): number {
    const { recurring, unit_amount_decimal: unit } = item.price;
    if (!recurring || recurring.usage_type === "metered" || !unit) return 0;
    const each = Number(unit) * (item.quantity ?? 1);
    const per = PER_MONTH[recurring.interval];
    return Number.isFinite(each) && per !== undefined ? (each * per) / recurring.interval_count : 0;
}
