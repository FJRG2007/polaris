/** Reading a Stripe account: which keys are taken, what is asked for, how its amounts are
 *  counted, and what is kept when an answer is not the expected one. */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const world = vi.hoisted(() => ({ source: null as Record<string, unknown> | null, kept: 0 }));

vi.mock("@polaris/db", () => {
    const sql = (strings: TemplateStringsArray, ...values: unknown[]) => ({ strings, values });
    return {
        Prisma: { sql, join: (values: unknown[]) => values },
        prisma: {
            $executeRaw: async () => (world.kept += 1),
            $transaction: async (work: unknown[]) => Promise.all(work),
            analyticsPayment: { deleteMany: async () => ({}) },
            analyticsRecurringDay: { deleteMany: async () => ({}), createMany: async () => ({}) },
            analyticsPaymentSource: {
                findMany: async () => (world.source ? [{ siteId: world.source.siteId }] : []),
                findUnique: async () => world.source,
                upsert: async (query: { create: Record<string, unknown> }) => {
                    world.source = query.create;
                },
                updateMany: async (query: { data: Record<string, unknown> }) => {
                    Object.assign(world.source!, query.data);
                }
            }
        }
    };
});
vi.mock("@polaris/config", () => ({ loadEnv: () => ({ POLARIS_MASTER_KEY: "k" }) }));
vi.mock("@polaris/storage", () => ({
    encryptSecret: (text: string) => ({ ciphertext: `sealed:${text}`, nonce: "n", keyId: "1" }),
    decryptSecret: (sealed: { ciphertext: string }) => sealed.ciphertext.slice("sealed:".length)
}));
vi.mock("@/lib/telemetry/store", () => ({ userHash: (key: string) => `hash(${key})` }));

const stripe = await import("@/lib/analytics-revenue/stripe");
const service = await import("@/lib/analytics-revenue/service");

const KEY = "rk_test_FIXTUREFIXTURE";
const asked: URL[] = [];
let answer: (url: URL) => Response;
const page = (data: unknown[], has_more = false) => Response.json({ data, has_more });

beforeEach(() => {
    asked.length = 0;
    world.source = null;
    world.kept = 0;
    answer = () => page([]);
    vi.stubGlobal(
        "fetch",
        vi.fn(async (input: URL) => {
            asked.push(input);
            return answer(input);
        })
    );
});
afterEach(() => vi.unstubAllGlobals());

const item = (price: object, quantity = 1) =>
    ({ id: "si", quantity, price: { currency: "eur", ...price } }) as never;

describe("a Stripe key", () => {
    it("is only taken when it can be limited to reading", () => {
        const takes = (key: string) => stripe.stripeKeySchema.safeParse(key).success;
        expect(takes(` ${KEY} `)).toBe(true);
        expect(takes("sk_live_FIXTUREFIXTURE")).toBe(false);
        expect(takes("pk_live_FIXTUREFIXTURE")).toBe(false);
        expect(takes("rk_live_")).toBe(false);
        expect(takes(`${KEY}\nx`)).toBe(false);
    });

    it("goes to Stripe alone, in a header, with the version pinned", async () => {
        await stripe.charges(KEY, { since: 5, after: "ch_1" });
        expect(asked[0]!.href).toBe(
            "https://api.stripe.com/v1/charges?limit=100&created%5Bgte%5D=5&starting_after=ch_1"
        );
        const [, init] = vi.mocked(fetch).mock.calls[0]!;
        expect(init?.headers).toMatchObject({ Authorization: `Bearer ${KEY}` });
        expect(init?.redirect).toBe("error");
    });

    it.each([
        [401, "key"],
        [403, "permission"],
        [429, "busy"],
        [500, "unreachable"]
    ])("answers %i with why", async (status, problem) => {
        answer = () => new Response("{}", { status });
        await expect(stripe.charges(KEY, {})).rejects.toMatchObject({ problem });
    });

    it("does not take a page it does not recognize for an empty one", async () => {
        answer = () => Response.json({ error: "?" });
        await expect(stripe.charges(KEY, {})).rejects.toMatchObject({ problem: "unreachable" });
    });
});

describe("amounts", () => {
    it("are read in each currency's own smallest unit", () => {
        expect(stripe.fromSmallest(1099, "usd")).toBe("10.99");
        expect(stripe.fromSmallest(5, "EUR")).toBe("0.05");
        expect(stripe.fromSmallest(500, "jpy")).toBe("500");
        expect(stripe.fromSmallest(500, "ugx")).toBe("5.00");
        expect(stripe.fromSmallest(500, "isk")).toBe("5.00");
        expect(stripe.fromSmallest(1500, "kwd")).toBe("1.500");
        expect(stripe.fromSmallest(-7, "eur")).toBe("-0.07");
        expect(stripe.fromSmallest(0, "eur")).toBe("0.00");
    });

    it("are brought to a month, leaving out what has no fixed price", () => {
        const every = (interval: string, interval_count = 1, usage_type = "licensed") => ({
            unit_amount_decimal: "1200",
            recurring: { interval, interval_count, usage_type }
        });
        expect(stripe.monthlyOf(item(every("month"), 3))).toBe(3600);
        expect(stripe.monthlyOf(item(every("year")))).toBe(100);
        expect(stripe.monthlyOf(item(every("month", 3)))).toBe(400);
        expect(Math.round(stripe.monthlyOf(item(every("week"))))).toBe(5214);
        expect(stripe.monthlyOf(item(every("month", 1, "metered")))).toBe(0);
        expect(stripe.monthlyOf(item({ recurring: null, unit_amount_decimal: "9" }))).toBe(0);
        expect(stripe.monthlyOf(item({ ...every("month"), unit_amount_decimal: null }))).toBe(0);
    });
});

describe("a connected account", () => {
    it("is kept only once everything it has to read answered", async () => {
        answer = (url) =>
            url.pathname.endsWith("subscriptions") ? new Response("", { status: 403 }) : page([]);
        await expect(service.connectPayments("site", KEY)).rejects.toMatchObject({
            problem: "permission"
        });
        expect(world.source).toBeNull();
    });

    it("keeps where it was when a pass fails, and says why", async () => {
        await service.connectPayments("site", KEY);
        expect(await service.syncPayments("site")).toMatchObject({
            live: false,
            keyTail: "TURE",
            problem: null,
            reading: false
        });
        const last = world.source!.lastSyncAt;
        answer = () => new Response("", { status: 401 });
        expect(await service.syncAllPayments()).toEqual({ read: 1, failed: 1 });
        expect(world.source).toMatchObject({ problem: "key", lastSyncAt: last });
        answer = () => page([]);
        expect(await service.syncAllPayments()).toEqual({ read: 1, failed: 0 });
        expect(world.source!.problem).toBeNull();
    });

    it("reads long histories a stretch at a time and goes on from there", async () => {
        await service.connectPayments("site", KEY);
        let made = 0;
        const charge = () => ({
            id: `ch_${(made += 1)}`,
            created: 1,
            currency: "eur",
            amount_captured: 100,
            amount_refunded: 0,
            status: "succeeded",
            captured: true
        });
        // Endless only for the walk back; anything recent is one page.
        const old = (url: URL) =>
            Number(url.searchParams.get("created[gte]")) < Date.now() / 1000 - 100 * 86_400;
        answer = (url) =>
            url.pathname === "/v1/charges" && old(url) ? page([charge()], true) : page([]);
        expect(await service.syncPayments("site")).toMatchObject({ reading: true });
        expect(world.source!.historyCursor).toBe("ch_10");
        asked.length = 0;
        answer = () => page([]);
        expect(await service.syncPayments("site")).toMatchObject({ reading: false });
        expect(asked.some((url) => url.searchParams.get("starting_after") === "ch_10")).toBe(true);
    });
});
