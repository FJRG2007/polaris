/**
 * The owner's sales report on the server: the database does the sums, over
 * the venue's checks closed between the two instants of the venue's own days,
 * in one consistent read; the report names those sums, keeps every total
 * exact when a long list is cut, and only a manager reads it - never a linked
 * device, whatever it is for.
 *
 * PostgreSQL is not available here: the SQL itself is asserted by its shape
 * and its bound values, and the figures from the rows it answers.
 */

import { join } from "node:path";
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readAppPackage } from "../../../../../scripts/app-package.mjs";

const VENUE = "0196f1d2-0000-7000-8000-0000000000a1";
const TABLE = "0196f1d2-0000-7000-8000-0000000000b1";
const CATEGORY = "0196f1d2-0000-7000-8000-0000000000c1";

const db = vi.hoisted(() => ({
    venue: [] as Array<Record<string, unknown>>,
    answers: [] as Array<Array<Record<string, unknown>>>,
    queries: [] as Array<{ sql: string; values: unknown[] }>,
    isolation: undefined as unknown,
    cookie: null as string | null,
    requirePermission: vi.fn(async (_permission: string) => ({ id: "owner-1", name: "Rocío" }))
}));

vi.mock("@polaris/db", async (original) => {
    const actual = await original<typeof import("@polaris/db")>();
    return {
        Prisma: actual.Prisma,
        prisma: {
            hospitalityVenue: {
                findFirst: vi.fn(
                    async (args: { where: { id?: string } }) =>
                        db.venue.find((v) => !args.where.id || v.id === args.where.id) ?? null
                ),
                findMany: vi.fn(async (args: { take?: number }) =>
                    db.venue.slice(0, args.take ?? db.venue.length)
                ),
                count: vi.fn(async () => db.venue.length)
            },
            $queryRaw: (query: { sql: string; values: unknown[] }) => {
                db.queries.push({ sql: query.sql, values: query.values });
                return { index: db.queries.length - 1 };
            },
            $transaction: async (
                list: Array<{ index: number }>,
                options: { isolationLevel?: unknown }
            ) => {
                db.isolation = options?.isolationLevel;
                return list.map((_, i) => db.answers[i] ?? []);
            },
            hospitalityDevice: {
                findUnique: vi.fn(async () => ({
                    id: "dev-1",
                    name: "Till",
                    venueId: VENUE,
                    role: "till",
                    revokedAt: null,
                    lastSeenAt: new Date()
                })),
                update: vi.fn()
            }
        }
    };
});
vi.mock("next/headers", () => ({
    cookies: async () => ({ get: () => (db.cookie ? { value: db.cookie } : undefined) })
}));
vi.mock("@polaris/app-host", () => ({
    host: {
        session: { requirePermission: db.requirePermission },
        workspaceScope: {
            currentShelf: async () => ({ orgId: null, orgName: null }),
            orgAccess: async () => null,
            activeAccount: async () => null
        }
    }
}));
vi.mock("@polaris-app/hospitality/src/lib/i18n", () => ({
    hospitalityT: async () => (key: string) => key
}));

const { readReport, readReports, readAllVenues, LIST_CAP } =
    await import("@polaris-app/hospitality/src/lib/reports");
const { ALL_VENUES_CAP } = await import("@polaris-app/hospitality/src/model/report-venues");
const { readReportAction } = await import("@polaris-app/hospitality/src/actions/reports");
const { hospitalityMcpTools } = await import("@polaris-app/hospitality/src/lib/mcp-tools");
const { BY_MANAGE } = await import("@polaris-app/hospitality/src/lib/own-permission");

/**
 * One Friday at Bar Sol, as the database groups it: three paid checks
 * (12.50 + 30.00 + 8.35 = 50.85), one refund of 4.00 and one check reopened
 * for 8.35, a comp and a discount, one voided caña.
 */
function friday() {
    const big = (n: number) => BigInt(n);
    return [
        // Paid checks grouped every way.
        [
            { dim: "total", orders: 3, sales: big(5085), covers: big(7) },
            { dim: "hour", hour: 13, orders: 1, sales: big(1250), covers: big(2) },
            { dim: "hour", hour: 21, orders: 2, sales: big(3835), covers: big(5) },
            { dim: "day", day: "2026-07-17", orders: 3, sales: big(5085), covers: big(7) },
            { dim: "waiter", waiter: "Ana", orders: 2, sales: big(4250), covers: big(6) },
            { dim: "waiter", waiter: "", orders: 1, sales: big(835), covers: big(1) },
            {
                dim: "table",
                tableId: TABLE,
                tableName: "Mesa 4",
                orders: 2,
                sales: big(4250),
                covers: big(6)
            },
            {
                dim: "table",
                tableId: null,
                tableName: null,
                orders: 1,
                sales: big(835),
                covers: big(1)
            },
            {
                dim: "area",
                areaId: null,
                areaName: null,
                orders: 3,
                sales: big(5085),
                covers: big(7)
            }
        ],
        // Products (allGross is taken before the cut).
        [
            {
                productId: "p1",
                name: "Croquetas",
                categoryId: CATEGORY,
                category: "Tapas",
                quantity: big(4),
                gross: big(2400),
                allGross: big(5785)
            },
            {
                productId: "p2",
                name: "Bravas",
                categoryId: CATEGORY,
                category: "Tapas",
                quantity: big(3),
                gross: big(1650),
                allGross: big(5785)
            },
            {
                productId: null,
                name: "Caña",
                categoryId: null,
                category: null,
                quantity: big(7),
                gross: big(1735),
                allGross: big(5785)
            }
        ],
        // Comps and discounts.
        [
            {
                kind: "comp",
                reason: "Regular",
                staff: "Ana",
                count: 1,
                amount: big(250),
                allComps: big(250),
                allDiscounts: big(450)
            },
            {
                kind: "discount",
                reason: "Happy hour",
                staff: "",
                count: 2,
                amount: big(450),
                allComps: big(250),
                allDiscounts: big(450)
            }
        ],
        // Voids, with the remakes' row first.
        [
            {
                dim: "remake",
                reason: "",
                staff: "",
                count: 1,
                quantity: big(1),
                amount: big(0),
                allCount: big(0),
                allAmount: big(0)
            },
            {
                dim: "void",
                reason: "Wrong table",
                staff: "Luis",
                count: 1,
                quantity: big(1),
                amount: big(250),
                allCount: big(1),
                allAmount: big(250)
            }
        ],
        // Payment methods: amount + rounding adds back to the sales.
        [
            { method: "card", count: 2, amount: big(4250), tips: big(300) },
            { method: "cash", count: 1, amount: big(835), tips: big(0) }
        ],
        [{ count: 1, lost: big(1200) }],
        [
            {
                kind: "reopen",
                method: "card",
                reason: "Wrong items",
                count: 1,
                amount: big(835),
                allRefunds: big(400),
                allReopened: big(835)
            },
            {
                kind: "refund",
                method: "cash",
                reason: "Cold",
                count: 1,
                amount: big(400),
                allRefunds: big(400),
                allReopened: big(835)
            }
        ],
        // The same stretch a week before.
        [{ orders: 2, sales: big(4000), covers: big(4), refunded: big(0) }]
    ];
}

describe("the sales report", () => {
    beforeEach(() => {
        db.venue = [
            {
                id: VENUE,
                name: "Bar Sol",
                currency: "EUR",
                country: "ES",
                timeZone: "",
                dayEndsAt: 360
            }
        ];
        db.answers = friday();
        db.queries = [];
        db.cookie = null;
        db.requirePermission.mockClear();
        db.requirePermission.mockImplementation(async () => ({ id: "owner-1", name: "Rocío" }));
    });

    it("adds up to the cent from the database's sums", async () => {
        const report = (await readReport(
            { venueId: VENUE, preset: "today" },
            new Date("2026-07-17T19:00:00Z")
        ))!;
        expect(report.totals).toMatchObject({
            sales: 5085,
            orders: 3,
            covers: 7,
            // 5085 / 3 = 1695 exactly; 5085 / 7 = 726.43 -> 726.
            averageCheck: 1695,
            perCover: 726,
            gross: 5785,
            comps: 250,
            discounts: 450,
            tips: 300,
            refunds: 400,
            reopened: 835,
            refunded: 1235,
            net: 5085 - 1235,
            walkouts: { count: 1, lost: 1200 },
            voids: { count: 1, amount: 250 },
            remakes: { count: 1, quantity: 1 }
        });
        // Gross less comps and discounts is what the checks charged (prices with tax included).
        expect(report.totals.gross - report.totals.comps - report.totals.discounts).toBe(
            report.totals.sales
        );
        // Every payment method together is the sales.
        expect(report.methods.reduce((sum, m) => sum + m.amount, 0)).toBe(report.totals.sales);
        expect(report.previous).toMatchObject({ sales: 4000, orders: 2, averageCheck: 2000 });
    });

    it("fills every hour and day, and groups the categories from the products", async () => {
        const report = (await readReport(
            { venueId: VENUE, preset: "today" },
            new Date("2026-07-17T19:00:00Z")
        ))!;
        expect(report.hours).toHaveLength(24);
        // The business day runs from 06:00: the hours start there and the night comes last.
        expect(report.hours.map((h) => h.hour).slice(0, 2)).toEqual([6, 7]);
        expect(report.hours.at(-1)?.hour).toBe(5);
        expect(report.hours.find((h) => h.hour === 13)).toEqual({
            hour: 13,
            orders: 1,
            sales: 1250
        });
        expect(report.hours.find((h) => h.hour === 14)).toEqual({ hour: 14, orders: 0, sales: 0 });
        expect(report.hours.reduce((sum, h) => sum + h.sales, 0)).toBe(report.totals.sales);
        expect(report.days).toEqual([{ day: "2026-07-17", orders: 3, covers: 7, sales: 5085 }]);
        expect(report.categories).toEqual([
            { id: CATEGORY, name: "Tapas", quantity: 7, gross: 4050 },
            { id: null, name: null, quantity: 7, gross: 1735 }
        ]);
        expect(report.waiters.map((w) => w.name)).toEqual(["Ana", ""]);
        expect(report.tables[0]).toMatchObject({ key: TABLE, name: "Mesa 4", sales: 4250 });
        expect(report.voids).toEqual([
            { reason: "Wrong table", by: "Luis", count: 1, quantity: 1, amount: 250 }
        ]);
    });

    it("names what offers took off and what surcharges and the service charge added, apart from the discounts", async () => {
        const big = (n: number) => BigInt(n);
        const all = {
            allComps: big(250),
            allDiscounts: big(450),
            allPromotions: big(600),
            allSurcharges: big(120),
            allService: big(380)
        };
        db.answers[2] = [
            {
                kind: "promotion",
                reason: "2x1 cañas",
                staff: "Ana",
                count: 3,
                amount: big(600),
                ...all
            },
            {
                kind: "discount",
                reason: "Happy hour",
                staff: "",
                count: 2,
                amount: big(450),
                ...all
            },
            { kind: "service", reason: "", staff: "Ana", count: 2, amount: big(380), ...all },
            { kind: "comp", reason: "Regular", staff: "Ana", count: 1, amount: big(250), ...all },
            { kind: "surcharge", reason: "", staff: "Ana", count: 4, amount: big(120), ...all }
        ];
        const report = (await readReport(
            { venueId: VENUE, preset: "today" },
            new Date("2026-07-17T19:00:00Z")
        ))!;
        expect(report.totals).toMatchObject({
            discounts: 450,
            comps: 250,
            promotions: 600,
            surcharges: 120,
            service: 380
        });
        expect(report.adjustments.map((a) => a.kind)).toEqual([
            "promotion",
            "discount",
            "service",
            "comp",
            "surcharge"
        ]);
        expect(report.adjustments[0]).toMatchObject({
            reason: "2x1 cañas",
            by: "Ana",
            amount: 600
        });
        const adjustments = db.queries[2]!.sql;
        // The offer comes off after the line's own discount, the service charge on top of the check's.
        expect(adjustments).toContain(`"promoOff"`);
        expect(adjustments).toContain(`"serviceBp"`);
        expect(adjustments).toContain("lt.gross - lt.off - lt.promo + lt.added");
    });

    it("keeps the totals whole when a list is cut", async () => {
        // Only the first comp group came back, but the database counted every one.
        db.answers[2] = [
            {
                kind: "comp",
                reason: "Regular",
                staff: "Ana",
                count: 1,
                amount: BigInt(250),
                allComps: BigInt(900),
                allDiscounts: BigInt(1450)
            }
        ];
        db.answers[1] = [
            {
                productId: "p1",
                name: "Croquetas",
                categoryId: CATEGORY,
                category: "Tapas",
                quantity: BigInt(4),
                gross: BigInt(2400),
                allGross: BigInt(99_999)
            }
        ];
        const report = (await readReport(
            { venueId: VENUE, preset: "today" },
            new Date("2026-07-17T19:00:00Z")
        ))!;
        expect(report.totals.comps).toBe(900);
        expect(report.totals.discounts).toBe(1450);
        expect(report.totals.gross).toBe(99_999);
    });

    it("asks for the venue's checks between the ends of its business days, in one repeatable read, with every value bound", async () => {
        await readReport({ venueId: VENUE, preset: "today" }, new Date("2026-07-17T19:00:00Z"));
        // The eight sums and the tips each Z shared.
        expect(db.queries).toHaveLength(9);
        expect(db.queries[8]!.sql).toContain("'shift.close'");
        expect(db.isolation).toBe("RepeatableRead");
        const [orders, products, , voids] = db.queries;
        expect(orders!.sql).toContain("GROUPING SETS");
        expect(orders!.sql).toContain(`AT TIME ZONE 'UTC') AT TIME ZONE`);
        expect(orders!.values).toContain("Europe/Madrid");
        expect(orders!.values).toContain(VENUE);
        const instants = orders!.values
            .filter((v): v is Date => v instanceof Date)
            .map((d) => d.toISOString());
        // 06:00 in Sevilla to 06:00 the next morning; the day bucket is taken off the same clock.
        expect(instants).toEqual(["2026-07-17T04:00:00.000Z", "2026-07-18T04:00:00.000Z"]);
        expect(orders!.sql).toContain("make_interval(mins =>");
        expect(orders!.values).toContain(360);
        for (const query of db.queries) {
            expect(query.sql).not.toContain(VENUE);
            expect(query.sql).not.toContain("Europe/Madrid");
        }
        expect(products!.values).toContain(LIST_CAP.products);
        expect(voids!.sql).toContain(`"sentAt" IS NOT NULL`);
        // The week before, cut at the same hour.
        const previous = db.queries[7]!.values.filter((v): v is Date => v instanceof Date).map(
            (d) => d.toISOString()
        );
        expect(previous).toContain("2026-07-10T04:00:00.000Z");
        expect(previous).toContain("2026-07-10T19:00:00.000Z");
    });

    it("answers nothing for an install with no venue, and refuses a venue that does not exist", async () => {
        db.venue = [];
        expect(await readReport({ venueId: null, preset: "today" })).toBeNull();
        await expect(readReport({ venueId: VENUE, preset: "today" })).rejects.toMatchObject({
            key: "orders.gone"
        });
    });

    it("is read only by a manager, and a linked device never reaches it", async () => {
        const answer = await readReportAction({ venueId: VENUE, preset: "yesterday" });
        expect(answer.ok).toBe(true);
        expect(db.requirePermission).toHaveBeenCalledWith("hospitality.reports.read");

        db.queries = [];
        db.cookie = "device-token";
        db.requirePermission.mockImplementation(async () => {
            throw new Error("NEXT_NOT_FOUND");
        });
        await expect(readReportAction({ venueId: VENUE, preset: "today" })).rejects.toThrow(
            "NEXT_NOT_FOUND"
        );
        expect(db.queries).toHaveLength(0);
    });

    it("refuses an input it cannot read before asking anybody", async () => {
        expect(
            await readReportAction({ preset: "custom", from: "2026-07-31", to: "2026-07-01" })
        ).toEqual({ ok: false, error: "errors.checkInput" });
        expect(db.requirePermission).not.toHaveBeenCalled();
    });

    it("offers the tab only to a manager, from the same permission the action checks", () => {
        const app = join(process.cwd(), "..", "hospitality", "src");
        const sections = readFileSync(join(app, "screens", "sections.ts"), "utf8");
        expect(sections).toMatch(/path: "reports"[^\n]*manager: true/);
        const page = readFileSync(
            join(app, "routes", "hospitality", "[[...path]]", "page.tsx"),
            "utf8"
        );
        // A manager is whoever holds hospitality.manage or a finer key it grants, the report one among them.
        expect(page).toContain(`holdsAny(user, ["hospitality.manage", ...BY_MANAGE])`);
        expect(BY_MANAGE).toContain("hospitality.reports.read");
        expect(page).toMatch(/if \(screen\.manager && !manager\) notFound\(\)/);
    });
});

const LONDON = "0196f1d2-0000-7000-8000-0000000000a2";

describe("the sales report across venues", () => {
    beforeEach(() => {
        db.venue = [
            {
                id: VENUE,
                name: "Bar Sol",
                currency: "EUR",
                country: "ES",
                timeZone: "",
                dayEndsAt: 360
            },
            {
                id: LONDON,
                name: "The Crown",
                currency: "GBP",
                country: "GB",
                timeZone: "Europe/London",
                dayEndsAt: 0
            }
        ];
        db.answers = friday();
        db.queries = [];
        db.cookie = null;
        db.requirePermission.mockClear();
        db.requirePermission.mockImplementation(async () => ({ id: "owner-1", name: "Rocío" }));
    });

    it("reads every venue on its own business day, and never adds two currencies", async () => {
        const answer = await readReportAction({ all: true, preset: "today" });
        if (!answer.ok) throw new Error(answer.error);
        const { report, venues } = answer;
        const all = answer.all!;
        expect(report).toBeNull();
        expect(venues).toHaveLength(2);
        expect(all.mixed).toBe(true);
        expect(all.currencies.map((g) => [g.currency, g.report.totals.sales])).toEqual([
            ["EUR", 5085],
            ["GBP", 5085]
        ]);
        expect(all.venues.map((v) => [v.name, v.currency, v.dayEndsAt])).toEqual([
            ["Bar Sol", "EUR", 360],
            ["The Crown", "GBP", 0]
        ]);
        // Nine queries per venue, each bound to its own venue and its own clock.
        expect(db.queries).toHaveLength(18);
        const [madrid, london] = [db.queries[0]!, db.queries[9]!];
        expect(madrid.values).toContain(VENUE);
        expect(madrid.values).toContain("Europe/Madrid");
        expect(madrid.values).toContain(360);
        expect(london.values).toContain(LONDON);
        expect(london.values).toContain("Europe/London");
        expect(london.values).toContain(0);
        expect(db.requirePermission).toHaveBeenCalledWith("hospitality.reports.read");
    });

    it("is one venue's report when there is only one", async () => {
        db.venue = db.venue.slice(0, 1);
        const result = await readReports(
            { all: true, venueId: null, preset: "today" },
            new Date("2026-07-17T19:00:00Z")
        );
        expect(result.all).toBeNull();
        expect(result.report?.venue.name).toBe("Bar Sol");
    });

    it("leaves out venues past the cap, and says how many", async () => {
        db.venue = Array.from({ length: ALL_VENUES_CAP + 3 }, (_, i) => ({
            id: `0196f1d2-0000-7000-8000-${String(i).padStart(12, "0")}`,
            name: `Bar ${i}`,
            currency: "EUR",
            country: "ES",
            timeZone: "",
            dayEndsAt: 360
        }));
        const all = (await readAllVenues(
            { all: true, venueId: null, preset: "today" },
            new Date("2026-07-17T19:00:00Z")
        ))!;
        expect(all.venues).toHaveLength(ALL_VENUES_CAP);
        expect(all.left).toBe(3);
        expect(all.mixed).toBe(false);
    });
});

describe("the assistant's sales tool", () => {
    beforeEach(() => {
        db.venue = [
            {
                id: VENUE,
                name: "Bar Sol",
                currency: "EUR",
                country: "ES",
                timeZone: "",
                dayEndsAt: 360
            }
        ];
        db.answers = friday();
        db.queries = [];
    });

    it("answers the totals, the change on the period before and the best sellers", async () => {
        const answer = await hospitalityMcpTools.hospitality_sales!(
            { venueId: VENUE, period: "custom", from: "2026-07-17" },
            {} as never
        );
        expect(answer).toMatchObject({
            output: {
                venue: "Bar Sol",
                from: "2026-07-17",
                to: "2026-07-17",
                timeZone: "Europe/Madrid",
                sales: 5085,
                net: 3850,
                checks: 3,
                refunds: 1235,
                previousSales: 4000,
                changePercent: 27.13,
                count: 3
            }
        });
        expect((answer as { output: { items: unknown[] } }).output.items[0]).toEqual({
            name: "Croquetas",
            category: "Tapas",
            quantity: 4,
            gross: 2400
        });
    });

    it("refuses a date it cannot read", async () => {
        const answer = await hospitalityMcpTools.hospitality_sales!(
            { period: "custom", from: "yesterday" },
            {} as never
        );
        expect(answer).toEqual({ refused: "errors.checkInput" });
        expect(db.queries).toHaveLength(0);
    });

    it("is declared for managers only, read only, in the manifest", () => {
        const manifest = readAppPackage(join(process.cwd(), "..", "hospitality", "package.json"));
        const tool = manifest.polaris.catalog.mcpTools.find(
            (x: { name: string }) => x.name === "hospitality_sales"
        );
        expect(tool).toMatchObject({ permission: "hospitality.reports.read", readOnly: true });
        expect(Object.keys(tool.output)).toEqual(
            expect.arrayContaining([
                "sales",
                "net",
                "checks",
                "covers",
                "previousSales",
                "changePercent"
            ])
        );
    });
});
