/**
 * Customers and loyalty on the server: a customer goes on a check only from
 * the venue's own group, points become the order's discount and a stamp card
 * one item's (never on top of another discount, never after a payment, never
 * past the balance an open check already holds), a paid check spends its
 * reward and earns on what it charged, a refund takes its share back and a
 * reopen undoes both. Erasing blanks everything personal and keeps the sales;
 * the trail never holds personal data; the export lists only those who agreed.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const V1 = "0196f1d2-0000-7000-8000-000000000001";
const V2 = "0196f1d2-0000-7000-8000-000000000002";
const V3 = "0196f1d2-0000-7000-8000-000000000003";
const ANA = "0196f1d2-0000-7000-8000-0000000000a1";
const LUIS = "0196f1d2-0000-7000-8000-0000000000a2";
const CHECK = "0196f1d2-0000-7000-8000-0000000000b1";
const OTHER_CHECK = "0196f1d2-0000-7000-8000-0000000000b2";
const COFFEE = "0196f1d2-0000-7000-8000-0000000000c1";
const FOOD = "0196f1d2-0000-7000-8000-0000000000c2";

type Row = Record<string, unknown>;

const db = vi.hoisted(() => ({
    venues: [] as Row[],
    programs: new Map<string, Row>(),
    customers: [] as Row[],
    orders: [] as Row[],
    lines: [] as Row[],
    products: [] as Row[],
    entries: [] as Row[],
    deliveries: [] as Row[],
    audit: vi.fn(async (_tx: unknown, _actor: unknown, _entry: unknown) => undefined)
}));

vi.mock("@polaris/db", () => {
    const pick = (row: Row | undefined) => (row ? { ...row } : null);
    const ordersOf = (id: string) => db.orders.find((o) => o.id === id);
    const withLines = (o: Row | undefined) =>
        o ? { ...o, lines: db.lines.filter((l) => l.orderId === o.id), payments: (o.payments as Row[] | undefined) ?? [] } : null;
    const inList = (value: unknown, cond: unknown) => (cond && typeof cond === "object" && "in" in (cond as Row) ? ((cond as { in: unknown[] }).in).includes(value) : cond === undefined || value === cond);
    const client = {
        hospitalityVenue: {
            findUnique: vi.fn(async ({ where }: { where: { id: string } }) => pick(db.venues.find((v) => v.id === where.id))),
            findFirst: vi.fn(async ({ where }: { where: { id: string } }) => pick(db.venues.find((v) => v.id === where.id))),
            count: vi.fn(async ({ where }: { where: { loyaltyGroupId: string } }) => db.venues.filter((v) => v.loyaltyGroupId === where.loyaltyGroupId).length),
            findMany: vi.fn(async () => db.venues),
            update: vi.fn(async ({ where, data }: { where: { id: string }; data: Row }) => Object.assign(db.venues.find((v) => v.id === where.id)!, data))
        },
        hospitalityLoyaltyProgram: {
            findUnique: vi.fn(async ({ where }: { where: { groupId: string } }) => db.programs.get(where.groupId) ?? null),
            upsert: vi.fn(async ({ where, create }: { where: { groupId: string }; create: Row }) => db.programs.set(where.groupId, create))
        },
        hospitalityLoyaltyEntry: {
            groupBy: vi.fn(async ({ where }: { where: { customerId: { in: string[] }; unit: string } }) => {
                const sums = new Map<string, number>();
                for (const e of db.entries) if (where.customerId.in.includes(e.customerId as string) && e.unit === where.unit) sums.set(e.customerId as string, (sums.get(e.customerId as string) ?? 0) + (e.amount as number));
                return [...sums].map(([customerId, amount]) => ({ customerId, _sum: { amount } }));
            }),
            findUnique: vi.fn(async ({ where }: { where: { key: string } }) => pick(db.entries.find((e) => e.key === where.key))),
            findMany: vi.fn(async ({ where }: { where: { orderId: string } }) => db.entries.filter((e) => e.orderId === where.orderId)),
            aggregate: vi.fn(async ({ where }: { where: { orderId: string; kind: string } }) => ({ _sum: { amount: db.entries.filter((e) => e.orderId === where.orderId && e.kind === where.kind).reduce((s, e) => s + (e.amount as number), 0) } })),
            createMany: vi.fn(async ({ data }: { data: Row[] }) => {
                for (const e of data) if (!db.entries.some((x) => x.key === e.key)) db.entries.push(e);
                return { count: data.length };
            })
        },
        hospitalityOrder: {
            findUnique: vi.fn(async ({ where }: { where: { id?: string; receiptToken?: string } }) => withLines(where.id ? ordersOf(where.id) : db.orders.find((o) => o.receiptToken === where.receiptToken))),
            findUniqueOrThrow: vi.fn(async ({ where }: { where: { id: string } }) => withLines(ordersOf(where.id))),
            updateMany: vi.fn(async ({ where, data }: { where: { id: string; status: { in: string[] }; version?: number }; data: Row }) => {
                const o = ordersOf(where.id);
                if (!o || !where.status.in.includes(o.status as string) || (where.version !== undefined && where.version !== o.version)) return { count: 0 };
                o.version = (o.version as number) + 1;
                void data;
                return { count: 1 };
            }),
            update: vi.fn(async ({ where, data }: { where: { id: string }; data: Row }) => Object.assign(ordersOf(where.id)!, data)),
            aggregate: vi.fn(async ({ where }: { where: { customerId: string; rewardKind: string; status: { in: string[] }; id?: { not: string } } }) => ({
                _sum: {
                    rewardUnits: db.orders
                        .filter((o) => o.customerId === where.customerId && o.rewardKind === where.rewardKind && where.status.in.includes(o.status as string) && o.id !== where.id?.not)
                        .reduce((s, o) => s + (o.rewardUnits as number), 0)
                }
            })),
            count: vi.fn(async ({ where }: { where: { customerId: string; status: { in: string[] } } }) => db.orders.filter((o) => o.customerId === where.customerId && where.status.in.includes(o.status as string)).length),
            groupBy: vi.fn(async () => [])
        },
        hospitalityOrderLine: {
            update: vi.fn(async ({ where, data }: { where: { id: string }; data: Row }) => Object.assign(db.lines.find((l) => l.id === where.id)!, data)),
            updateMany: vi.fn(async ({ where, data }: { where: { id: string }; data: Row }) => (Object.assign(db.lines.find((l) => l.id === where.id) ?? {}, data), { count: 1 }))
        },
        hospitalityProduct: {
            findMany: vi.fn(async ({ where }: { where: { id: { in: string[] } } }) => db.products.filter((p) => where.id.in.includes(p.id as string)))
        },
        hospitalityCustomer: {
            findUnique: vi.fn(async ({ where }: { where: { id?: string; code?: string; cardToken?: string } }) =>
                pick(db.customers.find((c) => (where.id ? c.id === where.id : where.code ? c.code === where.code : c.cardToken === where.cardToken)))
            ),
            findMany: vi.fn(async ({ where }: { where: Row }) => db.customers.filter((c) => c.groupId === where.groupId && c.erasedAt === null && inList(c.marketingConsent, where.marketingConsent))),
            updateMany: vi.fn(async ({ where }: { where: { id: string; groupId: string } }) => ({ count: db.customers.filter((c) => c.id === where.id && c.groupId === where.groupId && c.erasedAt === null).length })),
            update: vi.fn(async ({ where, data }: { where: { id: string }; data: Row }) => Object.assign(db.customers.find((c) => c.id === where.id)!, data)),
            create: vi.fn(async ({ data }: { data: Row }) => (db.customers.push({ erasedAt: null, ...data }), data))
        },
        hospitalityRefund: { findMany: vi.fn(async () => []) },
        hospitalityDelivery: { findUnique: vi.fn(async ({ where }: { where: { orderId: string } }) => pick(db.deliveries.find((d) => d.orderId === where.orderId))) }
    };
    return {
        Prisma: { DbNull: "DbNull" },
        prisma: { ...client, $transaction: vi.fn(async (run: (t: unknown) => Promise<unknown>) => run(client)) }
    };
});
vi.mock("@polaris-app/hospitality/src/lib/live", () => ({ publishHospitalityChange: vi.fn() }));
vi.mock("@polaris-app/hospitality/src/lib/pricing", () => ({ repriceOrder: vi.fn(async () => undefined) }));
vi.mock("@polaris-app/hospitality/src/lib/i18n", () => ({ hospitalityT: async () => (key: string, values?: Record<string, unknown>) => (values ? `${key} ${JSON.stringify(values)}` : key) }));
vi.mock("@polaris/app-host", () => ({ host: { domainService: { appBaseUrl: async () => "https://polaris.example" }, workspaceScope: { currentShelf: async () => ({ orgId: null, orgName: null }), orgAccess: async () => null, activeAccount: async () => null } } }));
vi.mock("@polaris-app/hospitality/src/lib/audit", async (load) => ({ ...(await load<object>()), audit: db.audit }));

const loyalty = await import("@polaris-app/hospitality/src/lib/loyalty");
const customers = await import("@polaris-app/hospitality/src/lib/customers");
const { prisma } = await import("@polaris/db");
const tx = prisma as never;

const waiter = { id: "u", name: "Ana W." };
const deviceOfV2 = { id: "d", name: "PDA", device: true, venueId: V2 };

function customer(id: string, groupId: string, extra: Row = {}): Row {
    return { id, groupId, venueId: groupId, name: "Ana", phone: "600 111 222", email: "ana@example.com", note: "", allergies: "nuts", marketingConsent: false, consentAt: null, code: "ABCD2345", cardToken: "t".repeat(32), erasedAt: null, ...extra };
}

function check(id: string, venueId: string, extra: Row = {}): Row {
    return { id, venueId, status: "open", version: 0, customerId: null, discount: null, taxIncluded: true, serviceBp: 0, rewardKind: "", rewardLineId: null, rewardUnits: 0, payments: [], total: 0, ...extra };
}

function sale(id: string, orderId: string, productId: string, unitPrice: number, quantity = 1, extra: Row = {}): Row {
    return { id, orderId, productId, unitPrice, quantity, taxRateBp: 1000, modifiers: null, discount: null, status: "sent", promoOff: 0, surcharge: 0, ...extra };
}

const lineId = (n: number) => `0196f1d2-0000-7000-8000-00000000d00${n}`;

beforeEach(() => {
    db.venues = [{ id: V1, loyaltyGroupId: null, name: "Bar" }, { id: V2, loyaltyGroupId: V1, name: "Terraza" }, { id: V3, loyaltyGroupId: null, name: "Otro" }];
    db.programs = new Map([[V1, { groupId: V1, kind: "points", pointsPerEuro: 1, centsPer100: 500, minRedeem: 100, stampsForReward: 9, stampCategoryIds: [COFFEE] }]]);
    db.customers = [customer(ANA, V1), customer(LUIS, V3, { name: "Luis", code: "WXYZ2345" })];
    db.orders = [check(CHECK, V2, { customerId: ANA })];
    db.lines = [sale(lineId(1), CHECK, COFFEE, 150, 2), sale(lineId(2), CHECK, FOOD, 2000)];
    db.products = [{ id: COFFEE, categoryId: COFFEE }, { id: FOOD, categoryId: FOOD }];
    db.entries = [{ key: "earn:old", customerId: ANA, venueId: V1, orderId: "old", unit: "points", kind: "earn", amount: 300 }];
    db.audit.mockClear();
});

describe("a customer on a check", () => {
    it("comes only from the venue's own group, and another venue's device reaches nothing", async () => {
        db.orders[0]!.customerId = null;
        await expect(customers.attachCustomer({ orderId: CHECK, customerId: LUIS }, waiter)).rejects.toMatchObject({ key: "customers.gone" });
        await expect(customers.attachCustomer({ orderId: CHECK, customerId: ANA }, { ...deviceOfV2, venueId: V1 })).rejects.toMatchObject({ key: "orders.gone" });
        await customers.attachCustomer({ orderId: CHECK, customerId: ANA }, deviceOfV2);
        expect(db.orders[0]!.customerId).toBe(ANA);
        expect(db.audit).toHaveBeenCalledWith(expect.anything(), deviceOfV2, { venueId: V2, orderId: CHECK, subjectId: ANA, kind: "order.customer" });
    });

    it("searches the group's customers only, a scanned code first", async () => {
        const found = await customers.searchCustomers({ venueId: V2, query: "abcd-2345", take: 20 }, deviceOfV2);
        expect(found.map((c) => c.id)).toEqual([ANA]);
        expect(found[0]!.balance).toBe(300);
        expect(vi.mocked(prisma.hospitalityCustomer.findMany).mock.calls.at(-1)![0]).toMatchObject({ where: { groupId: V1, erasedAt: null }, take: 20 });
        await expect(customers.searchCustomers({ venueId: V3, query: "", take: 20 }, deviceOfV2)).rejects.toMatchObject({ key: "orders.gone" });
    });
});

describe("redeeming", () => {
    it("points become the order's discount, never worth more than the check", async () => {
        const done = await loyalty.redeem({ kind: "points", orderId: CHECK, points: 200 }, waiter);
        expect(done).toEqual({ value: 1000, units: 200 });
        expect(db.orders[0]).toMatchObject({ rewardKind: "points", rewardUnits: 200, discount: { kind: "amount", value: 1000 } });
        expect(db.audit).toHaveBeenCalledWith(expect.anything(), waiter, expect.objectContaining({ kind: "loyalty.redeem", payload: { unit: "points", units: 200, value: 1000 } }));
    });

    it("refuses over what the balance has left once another open check holds some", async () => {
        db.orders.push(check(OTHER_CHECK, V1, { customerId: ANA, rewardKind: "points", rewardUnits: 150 }));
        await expect(loyalty.redeem({ kind: "points", orderId: CHECK, points: 200 }, waiter)).rejects.toMatchObject({ key: "loyalty.notEnough" });
        await expect(loyalty.redeem({ kind: "points", orderId: CHECK, points: 150 }, waiter)).resolves.toEqual({ value: 750, units: 150 });
    });

    it("never on top of another discount, after a payment, or below the minimum", async () => {
        db.orders[0]!.discount = { kind: "percent", value: 1000, reason: "staff" };
        await expect(loyalty.redeem({ kind: "points", orderId: CHECK, points: 100 }, waiter)).rejects.toMatchObject({ key: "loyalty.discountTaken" });
        db.orders[0]!.discount = null;
        await expect(loyalty.redeem({ kind: "points", orderId: CHECK, points: 50 }, waiter)).rejects.toMatchObject({ key: "loyalty.belowMinimum" });
        db.orders[0]!.payments = [{ id: "p" }];
        await expect(loyalty.redeem({ kind: "points", orderId: CHECK, points: 100 }, waiter)).rejects.toMatchObject({ key: "loyalty.afterPayment" });
    });

    it("a stamp card makes one stamping item free, and only with enough stamps", async () => {
        db.programs.set(V1, { ...db.programs.get(V1)!, kind: "stamps" });
        await expect(loyalty.redeem({ kind: "stamps", orderId: CHECK, lineId: null }, waiter)).rejects.toMatchObject({ key: "loyalty.notEnough" });
        db.entries.push({ key: "earn:s", customerId: ANA, venueId: V1, orderId: "s", unit: "stamps", kind: "earn", amount: 9 });
        await expect(loyalty.redeem({ kind: "stamps", orderId: CHECK, lineId: lineId(2) }, waiter)).rejects.toMatchObject({ key: "loyalty.noRewardLine" });
        await expect(loyalty.redeem({ kind: "stamps", orderId: CHECK, lineId: null }, waiter)).resolves.toEqual({ value: 150, units: 9 });
        expect(db.lines[0]!.discount).toMatchObject({ kind: "amount", value: 150 });
        expect(db.orders[0]).toMatchObject({ rewardKind: "stamps", rewardLineId: lineId(1), rewardUnits: 9 });
    });

    it("a check holding a reward keeps its customer until the reward is taken off", async () => {
        await loyalty.redeem({ kind: "points", orderId: CHECK, points: 100 }, waiter);
        await expect(customers.attachCustomer({ orderId: CHECK, customerId: null }, waiter)).rejects.toMatchObject({ key: "loyalty.rewardOnCheck" });
        await loyalty.cancelReward(CHECK, waiter);
        expect(db.orders[0]).toMatchObject({ rewardKind: "", rewardUnits: 0, discount: "DbNull" });
        await customers.attachCustomer({ orderId: CHECK, customerId: null }, waiter);
        expect(db.orders[0]!.customerId).toBeNull();
    });
});

describe("the ledger", () => {
    const paid = () => ({ ...(db.orders[0] as never as { id: string; venueId: string; customerId: string }), rewardKind: db.orders[0]!.rewardKind as string, rewardLineId: db.orders[0]!.rewardLineId as string | null, rewardUnits: db.orders[0]!.rewardUnits as number, lines: db.lines as never });

    it("a paid check spends its reward and earns on what it charged, never its service charge; once", async () => {
        db.orders[0]!.rewardKind = "points";
        db.orders[0]!.rewardUnits = 100;
        const earned = await loyalty.settleLoyalty(tx, paid(), { total: 2750, service: 250 }, waiter);
        expect(earned).toEqual({ unit: "points", earned: 25 });
        await loyalty.settleLoyalty(tx, paid(), { total: 2750, service: 250 }, waiter);
        const mine = db.entries.filter((e) => e.orderId === CHECK);
        expect(mine.map((e) => [e.kind, e.amount])).toEqual([["redeem", -100], ["earn", 25]]);
    });

    it("stamps count the stamping items, the free one left out", async () => {
        db.programs.set(V1, { ...db.programs.get(V1)!, kind: "stamps" });
        db.lines[0]!.discount = { kind: "amount", value: 150, reason: "card" };
        db.orders[0]!.rewardKind = "stamps";
        db.orders[0]!.rewardLineId = lineId(1);
        db.orders[0]!.rewardUnits = 9;
        expect(await loyalty.settleLoyalty(tx, paid(), { total: 2150, service: 0 }, waiter)).toEqual({ unit: "stamps", earned: 1 });
        expect(db.entries.find((e) => e.key === `redeem:${CHECK}`)?.amount).toBe(-9);
    });

    it("a delivery's fee earns neither points nor a stamp", async () => {
        const fee = { ...db.lines[0]!, id: "0196f1d2-0000-7000-8000-0000000000fe", productId: null, unitPrice: 300, quantity: 1, discount: null };
        db.lines.push(fee);
        db.deliveries.push({ orderId: CHECK, feeLineId: fee.id });
        expect(await loyalty.settleLoyalty(tx, paid(), { total: 2800, service: 0 }, waiter)).toEqual({ unit: "points", earned: 25 });
        db.entries.length = 0;
        db.programs.set(V1, { ...db.programs.get(V1)!, kind: "stamps", stampCategoryIds: [] });
        const withFee = await loyalty.settleLoyalty(tx, paid(), { total: 2800, service: 0 }, waiter);
        db.lines.pop();
        db.deliveries.length = 0;
        db.entries.length = 0;
        expect(withFee).toEqual(await loyalty.settleLoyalty(tx, paid(), { total: 2500, service: 0 }, waiter));
    });

    it("a customer of another group earns nothing here", async () => {
        db.orders[0]!.customerId = LUIS;
        expect(await loyalty.settleLoyalty(tx, { ...paid(), customerId: LUIS }, { total: 5000, service: 0 }, waiter)).toBeNull();
        expect(db.entries.filter((e) => e.orderId === CHECK)).toEqual([]);
    });

    it("a refund takes back its share, a reopen the rest and gives the reward back", async () => {
        db.orders[0]!.rewardKind = "points";
        db.orders[0]!.rewardUnits = 100;
        await loyalty.settleLoyalty(tx, paid(), { total: 2500, service: 0 }, waiter);
        const order = { id: CHECK, venueId: V2, total: 2500 };
        expect(await loyalty.reverseOnRefund(tx, order, "r1", 1000, waiter)).toBe(10);
        expect(await loyalty.reverseOnRefund(tx, order, "r1", 1000, waiter)).toBe(0);
        await loyalty.undoOnReopen(tx, order, waiter);
        const sum = (kind: string) => db.entries.filter((e) => e.orderId === CHECK && e.kind === kind).reduce((s, e) => s + (e.amount as number), 0);
        expect(sum("earn") + sum("reverse")).toBe(0);
        expect(sum("redeem") + sum("restore")).toBe(0);
    });
});

describe("personal data", () => {
    it("consent is dated when given, and the trail names fields, never their values", async () => {
        const saved = await customers.saveCustomer({ id: ANA, venueId: V2, name: "Ana María", phone: "600 111 222", email: "ana@example.com", note: "", allergies: "nuts", marketingConsent: true }, waiter);
        expect(saved.consentAt).not.toBeNull();
        const entry = db.audit.mock.calls.at(-1)![2];
        expect(entry).toEqual({ venueId: V2, subjectId: ANA, kind: "customer.edit", payload: { fields: ["name", "marketingConsent"], marketingConsent: true } });
        expect(JSON.stringify(entry)).not.toContain("María");
    });

    it("a new customer gets a card, and another group's customer cannot be edited from here", async () => {
        const id = "0196f1d2-0000-7000-8000-0000000000a9";
        const saved = await customers.saveCustomer({ id, venueId: V2, name: "Pepe", phone: "", email: "", note: "", allergies: "", marketingConsent: false }, waiter);
        expect(saved.code).toMatch(/^[2-9A-HJKMNP-Z]{8}$/);
        expect(db.customers.find((c) => c.id === id)).toMatchObject({ groupId: V1, venueId: V2, consentAt: null });
        await expect(customers.saveCustomer({ id: LUIS, venueId: V2, name: "x", phone: "", email: "", note: "", allergies: "", marketingConsent: false }, waiter)).rejects.toMatchObject({ key: "customers.gone" });
    });

    it("erasing blanks everything personal and the card, keeps the row, and waits for an open check", async () => {
        await expect(customers.eraseCustomer({ venueId: V1, customerId: ANA }, waiter)).rejects.toMatchObject({ key: "customers.onOpenCheck" });
        db.orders[0]!.status = "paid";
        await customers.eraseCustomer({ venueId: V1, customerId: ANA }, waiter);
        expect(db.customers[0]).toMatchObject({ id: ANA, name: "", phone: "", email: "", allergies: "", marketingConsent: false, code: null, cardToken: null });
        expect(db.customers[0]!.erasedAt).toBeInstanceOf(Date);
        expect(db.orders[0]!.customerId).toBe(ANA);
        expect(db.audit.mock.calls.at(-1)![2]).toEqual({ venueId: V1, subjectId: ANA, kind: "customer.erase" });
        await expect(customers.customerHistory({ venueId: V1, customerId: ANA }, waiter)).rejects.toMatchObject({ key: "customers.gone" });
    });

    it("exports only the customers who agreed to marketing", async () => {
        db.customers.push(customer("0196f1d2-0000-7000-8000-0000000000a3", V1, { name: "Eva", marketingConsent: true, consentAt: new Date("2026-11-01T10:00:00Z"), code: "QQQQ2345" }));
        const out = await customers.exportCustomers(V1, waiter);
        expect(out.count).toBe(1);
        expect(out.csv).toContain("Eva");
        expect(out.csv).not.toContain("Ana");
        expect(out.csv).toContain("2026-11-01");
    });
});

describe("venue groups", () => {
    it("share only a venue with customers of its own, and a shared venue cannot join another", async () => {
        await expect(loyalty.setLoyaltyGroup({ venueId: V3, groupVenueId: V2 }, waiter)).rejects.toMatchObject({ key: "loyalty.groupNotOwn" });
        await expect(loyalty.setLoyaltyGroup({ venueId: V1, groupVenueId: V3 }, waiter)).rejects.toMatchObject({ key: "loyalty.groupInUse" });
        await loyalty.setLoyaltyGroup({ venueId: V3, groupVenueId: V1 }, waiter);
        expect(db.venues[2]!.loyaltyGroupId).toBe(V1);
    });
});
