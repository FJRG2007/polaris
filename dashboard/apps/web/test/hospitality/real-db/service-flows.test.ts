/**
 * The service's main flows against a real PostgreSQL, through the same lib
 * functions the screens call: the venue and its menu, a table's check from the
 * first round to the payment, its full invoice and refund, a delivery to the
 * door and the Z, the time clock, ordering from the table, the guest menu and
 * the reports. Every other Hospitality test replaces the database with a map,
 * so a trigger, a constraint, a JSON null or a column type is only ever met
 * here.
 *
 * Gated: it runs with `POLARIS_HOSPITALITY_PG=1` and `POLARIS_DATABASE_URL`
 * pointing at a database with every migration applied, and is skipped
 * everywhere else (CI has no database). Each run makes its own venue with
 * fresh ids; the append-only tables keep what it wrote, which is what they
 * are for. Only what has no local backend is replaced: the dashboard's host
 * services (automations, notifications, printers, the domain, the reader's
 * language) and the live channel to open screens.
 */

import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const RUN = Boolean(process.env.POLARIS_HOSPITALITY_PG);

const host = vi.hoisted(() => ({
    /** The one printer the venue has: its papers go to `printTicket`, which takes them all. */
    printer: { id: "0196f1d2-0000-7000-8000-00000000a001", name: "Till", address: "192.168.1.50", port: 9100, paper: "80", role: "receipt", problem: null },
    emit: vi.fn(async () => undefined),
    notify: vi.fn(async () => undefined),
    printTicket: vi.fn(async () => ({ ok: true })),
    push: vi.fn(async () => undefined)
}));

vi.mock("@polaris/app-host", () => ({
    host: {
        automations: { emitOwnAppEvent: host.emit },
        notificationsDispatch: { notify: host.notify },
        accessHolders: { usersWithPermission: vi.fn(async () => []) },
        domainService: { appBaseUrl: vi.fn(async () => "https://polaris.example.test") },
        i18nRequest: { getLocale: vi.fn(async () => "en-US"), getClient: vi.fn(async () => undefined) },
        i18nLocaleService: { getUserLocale: vi.fn(async () => "en-US") },
        receiptPrinters: { listPrinters: vi.fn(async () => [host.printer]), printTicket: host.printTicket, openDrawer: vi.fn(async () => ({ ok: true })) },
        webPush: { pushToSubscriptions: host.push },
        session: {
            requireUser: vi.fn(async () => ({ id: "manager" })),
            sessionCan: vi.fn(() => true),
            requirePermission: vi.fn(async () => ({ id: "manager" }))
        }
    }
}));
vi.mock("@polaris-app/hospitality/src/lib/live", () => ({ publishHospitalityChange: vi.fn() }));

type Libs = Awaited<ReturnType<typeof load>>;

async function load() {
    const [db, catalog, orders, till, refunds, invoices, delivery, clock, selfOrder, publicMenu, reports, stock, staff, customers, loyalty] = await Promise.all([
        import("@polaris/db"),
        import("@polaris-app/hospitality/src/lib/catalog"),
        import("@polaris-app/hospitality/src/lib/orders"),
        import("@polaris-app/hospitality/src/lib/till"),
        import("@polaris-app/hospitality/src/lib/refunds"),
        import("@polaris-app/hospitality/src/lib/invoices"),
        import("@polaris-app/hospitality/src/lib/delivery"),
        import("@polaris-app/hospitality/src/lib/clock"),
        import("@polaris-app/hospitality/src/lib/self-order"),
        import("@polaris-app/hospitality/src/lib/public-menu"),
        import("@polaris-app/hospitality/src/lib/reports"),
        import("@polaris-app/hospitality/src/lib/stock"),
        import("@polaris-app/hospitality/src/lib/staff"),
        import("@polaris-app/hospitality/src/lib/customers"),
        import("@polaris-app/hospitality/src/lib/loyalty")
    ]);
    const [printing, accounts, reservations, purchasing, pricingAdmin, kitchenPass, pickup, display, kitchenMessages, stockReports, devices] = await Promise.all([
        import("@polaris-app/hospitality/src/lib/printing"),
        import("@polaris-app/hospitality/src/lib/accounts"),
        import("@polaris-app/hospitality/src/lib/reservations"),
        import("@polaris-app/hospitality/src/lib/purchasing"),
        import("@polaris-app/hospitality/src/lib/pricing-admin"),
        import("@polaris-app/hospitality/src/lib/kitchen-pass"),
        import("@polaris-app/hospitality/src/lib/pickup"),
        import("@polaris-app/hospitality/src/lib/display"),
        import("@polaris-app/hospitality/src/lib/kitchen-messages"),
        import("@polaris-app/hospitality/src/lib/stock-reports"),
        import("@polaris-app/hospitality/src/lib/devices")
    ]);
    const [schemas, orderSchemas, tillSchemas, invoiceSchemas, deliverySchemas, clockSchemas, selfOrderModel, reportRanges, stockSchemas, customerSchemas, reservationRules, pricingSchemas, kitchenSchemas] = await Promise.all([
        import("@polaris-app/hospitality/src/model/schemas"),
        import("@polaris-app/hospitality/src/model/order-schemas"),
        import("@polaris-app/hospitality/src/model/till-schemas"),
        import("@polaris-app/hospitality/src/model/invoice-schemas"),
        import("@polaris-app/hospitality/src/model/delivery-schemas"),
        import("@polaris-app/hospitality/src/model/clock-schemas"),
        import("@polaris-app/hospitality/src/model/self-order"),
        import("@polaris-app/hospitality/src/model/report-ranges"),
        import("@polaris-app/hospitality/src/model/stock-schemas"),
        import("@polaris-app/hospitality/src/model/customer-schemas"),
        import("@polaris-app/hospitality/src/model/reservations"),
        import("@polaris-app/hospitality/src/model/pricing-schemas"),
        import("@polaris-app/hospitality/src/model/kitchen-schemas")
    ]);
    return {
        prisma: db.prisma,
        catalog, orders, till, refunds, invoices, delivery, clock, selfOrder, publicMenu, reports, stock, staff, customers, loyalty,
        printing, accounts, reservations, purchasing, pricingAdmin, kitchenPass, pickup, display, kitchenMessages, stockReports, devices,
        reservationRules, pricingSchemas, kitchenSchemas,
        schemas, orderSchemas, tillSchemas, invoiceSchemas, deliverySchemas, clockSchemas, selfOrderModel, reportRanges, stockSchemas, customerSchemas
    };
}

/** What each run makes: its own venue, people and menu, under names no other run shares. */
const run = randomUUID().slice(0, 8);
const user = { id: randomUUID(), name: `Ana ${run}` };
const approve = async () => ({ id: user.id, name: user.name, via: "account" as const });

/** Everything this process logged as an error: a swallowed database failure (the stock taken after a send, a print) is still a failure here. */
const errors: unknown[][] = [];
const logged = vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    errors.push(args);
});

/**
 * The first run's sample: a venue, its room of tables and the sample menu in the
 * reader's language. It is made only on a database with no venue, so on one an
 * earlier run already filled it this checks that nothing is made again; run the
 * suite once on an emptied copy of the database to see it made.
 */
/** What was logged since the last ask, emptied. */
function swallowedErrors(): string[] {
    const seen = errors.map((args) => args.map((a) => (a instanceof Error ? `${a.name}: ${a.message}` : String(a))).join(" "));
    errors.length = 0;
    return seen;
}

describe.skipIf(!RUN)("Hospitality's first run against a real PostgreSQL", () => {
    it("makes the sample venue, its tables and the sample menu once, and nothing after", async () => {
        const { prisma } = await import("@polaris/db");
        const { seedSample } = await import("@polaris-app/hospitality/src/lib/catalog");
        const { hospitalityT } = await import("@polaris-app/hospitality/src/lib/i18n");
        const t = await hospitalityT();
        const words = { venue: t("setup.sampleVenue"), room: t("setup.sampleRoom"), sample: t("setup.sampleCsv") };
        const empty = (await prisma.hospitalityVenue.count()) === 0;
        const products = await prisma.hospitalityProduct.count();
        await seedSample(words, "ES", user);
        const venues = await prisma.hospitalityVenue.findMany({ include: { rooms: { include: { tables: true } } } });
        if (empty) {
            expect(venues).toHaveLength(1);
            expect(venues[0]).toMatchObject({ name: words.venue, country: "ES", currency: "EUR" });
            expect(venues[0]!.rooms[0]!.tables).toHaveLength(8);
            if (products === 0) expect(await prisma.hospitalityProduct.count()).toBeGreaterThan(0);
        }
        const count = venues.length;
        await seedSample(words, "ES", user);
        expect(await prisma.hospitalityVenue.count()).toBe(count);
        expect(swallowedErrors()).toEqual([]);
    });
});

describe.skipIf(!RUN)("Hospitality against a real PostgreSQL", () => {
    let L: Libs;
    const venue = { id: "", tables: [] as string[] };
    const menu = { category: "", paella: "", wine: "", flan: "", setMenu: "", rice: "", riceLevel: 0 };
    const people = { ana: "", luis: "", cook: "" };
    let customerId = "";

    afterEach(() => {
        expect(swallowedErrors()).toEqual([]);
    });

    afterAll(async () => {
        logged.mockRestore();
        await L?.prisma.$disconnect();
    });

    beforeAll(async () => {
        L = await load();
        const { schemas, catalog, staff, orderSchemas, stock, stockSchemas } = L;
        venue.id = await catalog.saveVenue(
            schemas.venueInput.parse({
                id: null,
                name: `Bar ${run}`,
                businessName: `Hostelería ${run} SL`,
                taxId: "B12345674",
                address: "Calle Mayor 1, 28013 Madrid",
                ticketPrefix: "T",
                invoicePrefix: "F",
                country: "ES",
                tipsEnabled: true,
                tipPool: { mode: "equal" }
            }),
            user
        );
        await L.orders.saveFloor(
            orderSchemas.floorInput.parse({
                venueId: venue.id,
                roomId: null,
                name: "Sala",
                tables: [1, 2, 3, 4].map((n) => ({ id: null, name: String(n), x: n * 3, y: 1, width: 2, height: 2, shape: "square", seats: 4 }))
            }),
            user.id
        );
        const tables = await L.prisma.hospitalityTable.findMany({ where: { room: { venueId: venue.id } }, orderBy: { name: "asc" }, select: { id: true } });
        venue.tables = tables.map((t) => t.id);
        await L.printing.setTillPrinter(venue.id, host.printer.id);
        await L.printing.setStationPrinter(venue.id, "kitchen", host.printer.id);
        people.ana = await staff.addServer(orderSchemas.staffInput.parse({ venueId: venue.id, name: user.name, role: "waiter" }), user);
        people.luis = await staff.addServer(orderSchemas.staffInput.parse({ venueId: venue.id, name: `Luis ${run}`, role: "waiter", pin: "4826" }), user);
        people.cook = await staff.addServer(orderSchemas.staffInput.parse({ venueId: venue.id, name: `Marta ${run}`, role: "manager", pin: "7391" }), user);

        menu.category = await catalog.saveCategory(schemas.categoryInput.parse({ id: null, name: `Cocina ${run}` }), user.id);
        const product = (over: Record<string, unknown>) => catalog.saveProduct(schemas.productInput.parse({ id: null, categoryId: menu.category, taxRateBp: 1000, ...over }), user.id);
        menu.paella = await product({
            name: `Paella ${run}`,
            price: 1500,
            allergens: ["crustaceans"],
            modifiers: [{ id: "size", name: "Size", min: 0, max: 1, options: [{ id: "big", name: "Big", price: 300 }] }]
        });
        menu.wine = await product({ name: `Rioja ${run}`, price: 2000, taxRateBp: 2100, station: "bar" });
        menu.flan = await product({ name: `Flan ${run}`, price: 500 });
        menu.setMenu = await product({
            name: `Menú del día ${run}`,
            price: 1400,
            setMenu: {
                courses: [
                    { id: "first", name: "First", course: 1, picks: 1, options: [{ productId: menu.paella, supplement: 200 }] },
                    { id: "dessert", name: "Dessert", course: 3, picks: 1, options: [{ productId: menu.flan }] }
                ]
            }
        });

        // Rice: a stock item the paella's recipe takes 250 g of, its big size 100 g more.
        menu.rice = await stock.saveItem(stockSchemas.itemInput.parse({ id: null, name: `Arroz ${run}`, unit: "g", cost: 2, venueId: venue.id, low: 100 }), user);
        await stock.recordMovement(stockSchemas.movementInput.parse({ id: randomUUID(), venueId: venue.id, itemId: menu.rice, kind: "purchase", quantity: 5000, reason: "", unitCost: 2 }), user);
        await stock.saveRecipe(stockSchemas.recipeInput.parse({ productId: menu.paella, rows: [{ itemId: menu.rice, quantity: 250, unit: "g" }] }), user);
        await stock.saveRecipe(stockSchemas.recipeInput.parse({ productId: menu.paella, optionId: "big", rows: [{ itemId: menu.rice, quantity: 100, unit: "g" }] }), user);
        menu.riceLevel = 5000;
    });

    async function riceOnHand(): Promise<number> {
        const level = await L.prisma.hospitalityStockLevel.findUnique({ where: { venueId_itemId: { venueId: venue.id, itemId: menu.rice } } });
        return level?.onHand ?? 0;
    }

    describe("1. the venue and its menu", () => {
        it("stores the products, the set menu and the recipe as the screens read them", async () => {
            const read = await L.catalog.readMenu(venue.id);
            const names = JSON.stringify(read);
            expect(names).toContain(`Paella ${run}`);
            expect(names).toContain(`Menú del día ${run}`);
            const set = await L.prisma.hospitalityProduct.findUniqueOrThrow({ where: { id: menu.setMenu }, select: { setMenu: true, modifiers: true } });
            expect(set.setMenu).toMatchObject({ courses: [{ id: "first" }, { id: "dessert" }] });
            const plain = await L.prisma.hospitalityProduct.findUniqueOrThrow({ where: { id: menu.flan }, select: { setMenu: true } });
            expect(plain.setMenu).toBeNull();
            const recipe = await L.stock.readRecipe(menu.paella, venue.id);
            expect(JSON.stringify(recipe)).toContain(menu.rice);
            expect(await riceOnHand()).toBe(5000);
        });
    });

    const dine = { orderId: randomUUID(), paella: randomUUID(), wine: randomUUID(), set: randomUUID(), setFirst: randomUUID(), setDessert: randomUUID(), flan: randomUUID(), ticketNo: "", total: 0 };

    describe("2. a table's check, from the first round to the payment", () => {
        it("opens the till with a float", async () => {
            const shiftId = await L.till.startShift(venue.id, 15000, user);
            expect(shiftId).toMatch(/[0-9a-f-]{36}/);
            await expect(L.till.startShift(venue.id, 100, user)).rejects.toMatchObject({ key: "till.shiftOpen" });
        });

        it("opens a check at a table, and the same table again lands on it", async () => {
            const id = await L.orders.openOrder(L.orderSchemas.openOrderInput.parse({ id: dine.orderId, venueId: venue.id, tableId: venue.tables[0], covers: 2 }), user);
            expect(id).toBe(dine.orderId);
            const again = await L.orders.openOrder(L.orderSchemas.openOrderInput.parse({ id: randomUUID(), venueId: venue.id, tableId: venue.tables[0] }), user);
            expect(again).toBe(dine.orderId);
        });

        it("adds a modified dish, a wine, a set menu with its chosen dishes and a dessert never sent", async () => {
            const input = L.orderSchemas.addLinesInput.parse({
                orderId: dine.orderId,
                lines: [
                    { id: dine.paella, productId: menu.paella, quantity: 1, modifierIds: ["big"], course: 1 },
                    { id: dine.wine, productId: menu.wine, quantity: 1 },
                    {
                        id: dine.set,
                        productId: menu.setMenu,
                        quantity: 1,
                        set: [
                            { id: dine.setFirst, courseId: "first", productId: menu.paella },
                            { id: dine.setDessert, courseId: "dessert", productId: menu.flan }
                        ]
                    }
                ]
            });
            await L.orders.addLines(input, user);
            // A replay adds nothing.
            await L.orders.addLines(input, user);
            const lines = await L.prisma.hospitalityOrderLine.findMany({ where: { orderId: dine.orderId } });
            expect(lines).toHaveLength(5);
            const byId = new Map(lines.map((l) => [l.id, l]));
            expect(byId.get(dine.paella)).toMatchObject({ unitPrice: 1500, modifiers: [{ name: "Big", price: 300 }], status: "pending" });
            expect(byId.get(dine.set)).toMatchObject({ unitPrice: 1400, status: "set", modifiers: [{ name: `Paella ${run}`, price: 200 }, { name: `Flan ${run}`, price: 0 }] });
            expect(byId.get(dine.setFirst)).toMatchObject({ unitPrice: 0, setOf: dine.set, course: 1 });
            expect(byId.get(dine.setDessert)).toMatchObject({ unitPrice: 0, setOf: dine.set, course: 3 });
            expect(byId.get(dine.paella)!.discount).toBeNull();
        });

        it("sends the first course and the drinks to the kitchen, taking their stock", async () => {
            const fired = await L.orders.fireLines(dine.orderId, null, user, true);
            expect(new Set(fired)).toEqual(new Set([dine.paella, dine.wine, dine.setFirst]));
            const lines = await L.prisma.hospitalityOrderLine.findMany({ where: { orderId: dine.orderId } });
            const byId = new Map(lines.map((l) => [l.id, l]));
            for (const id of fired) expect(byId.get(id)).toMatchObject({ status: "sent" });
            expect(byId.get(dine.paella)!.stockAt).toBeInstanceOf(Date);
            expect(byId.get(dine.set)!.sentAt).toBeInstanceOf(Date);
            expect(byId.get(dine.setDessert)).toMatchObject({ status: "pending", stockAt: null });
            const moves = await L.prisma.hospitalityStockMovement.findMany({ where: { venueId: venue.id, orderId: dine.orderId, kind: "sale" } });
            // The big paella: 250 g + 100 g; the set menu's paella: 250 g.
            expect(moves.reduce((s, m) => s + m.quantity, 0)).toBe(-600);
            menu.riceLevel -= 600;
            expect(await riceOnHand()).toBe(menu.riceLevel);
        });

        it("shows the kitchen what was sent, and bumps it ready", async () => {
            const kitchen = await L.till.readKitchen(venue.id, null);
            expect(JSON.stringify(kitchen)).toContain(dine.paella);
            await L.till.markLines([dine.paella, dine.setFirst], true, user);
            const lines = await L.prisma.hospitalityOrderLine.findMany({ where: { id: { in: [dine.paella, dine.setFirst] } } });
            for (const l of lines) expect(l).toMatchObject({ status: "ready" });
            expect(lines[0]!.readyAt).toBeInstanceOf(Date);
        });

        it("attaches a customer with a points card", async () => {
            await L.loyalty.saveProgram(L.customerSchemas.programInput.parse({ venueId: venue.id, kind: "points", pointsPerEuro: 1, centsPer100: 100, minRedeem: 10, stampsForReward: 10 }), user);
            customerId = randomUUID();
            const card = await L.customers.saveCustomer(L.customerSchemas.customerInput.parse({ id: customerId, venueId: venue.id, name: "Lucía", phone: "600 11 22 33" }), user);
            expect(card.name).toBe("Lucía");
            await L.customers.attachCustomer(L.customerSchemas.attachInput.parse({ orderId: dine.orderId, customerId }), user);
            expect((await L.prisma.hospitalityOrder.findUniqueOrThrow({ where: { id: dine.orderId } })).customerId).toBe(customerId);
        });

        it("adds a dessert never sent, and is paid in cash with a tip: closed, numbered, its stock taken and points earned", async () => {
            await L.orders.addLines(L.orderSchemas.addLinesInput.parse({ orderId: dine.orderId, lines: [{ id: dine.flan, productId: menu.flan, quantity: 1 }] }), user);
            // 1800 (big paella) + 2000 (wine) + 1600 (set menu with its supplement) + 500 (flan).
            dine.total = 5900;
            const payment = randomUUID();
            const input = L.tillSchemas.payInput.parse({ orderId: dine.orderId, payments: [{ id: payment, method: "cash", amount: dine.total, tip: 300, tendered: 7000 }] });
            const paid = await L.till.pay(input, user);
            expect(paid).toMatchObject({ closed: true, due: 0 });
            expect(paid.ticketNo).toMatch(/^T\d{4}-\d{6}$/);
            dine.ticketNo = paid.ticketNo!;
            // A replay answers the same and takes nothing twice.
            expect(await L.till.pay(input, user)).toMatchObject({ closed: true, ticketNo: dine.ticketNo });
            const order = await L.prisma.hospitalityOrder.findUniqueOrThrow({ where: { id: dine.orderId }, include: { payments: true, lines: true } });
            expect(order).toMatchObject({ status: "paid", total: dine.total, ticketNo: dine.ticketNo });
            expect(order.payments).toHaveLength(1);
            expect(order.lines.every((l) => l.status === "void" || l.stockAt !== null)).toBe(true);
            const ledger = await L.prisma.hospitalityLoyaltyEntry.findMany({ where: { customerId } });
            expect(ledger.reduce((s, e) => s + e.amount, 0)).toBe(59);
            expect(await riceOnHand()).toBe(menu.riceLevel);
            expect(host.emit).toHaveBeenCalledWith(expect.objectContaining({ name: "hospitality.bill-paid" }));
        });

        it("refuses any change to the paid check in the database itself", async () => {
            await expect(L.prisma.hospitalityOrder.update({ where: { id: dine.orderId }, data: { total: 1 } })).rejects.toThrow(/paid order cannot be changed/);
            await expect(L.prisma.hospitalityOrderLine.update({ where: { id: dine.wine }, data: { unitPrice: 1 } })).rejects.toThrow(/paid order cannot be changed/);
        });
    });

    describe("3. the full invoice, a refund and a reopen", () => {
        const fiscal = () => L.invoiceSchemas.customerInput.parse({ name: "Acme SL", taxId: "A58818501", address: "Gran Vía 2", postcode: "28013", city: "Madrid", country: "ES" });
        let invoiceNumber = "";

        it("issues one full invoice for the paid check, however often it is asked", async () => {
            const first = await L.invoices.issueInvoice(dine.orderId, fiscal(), { kind: "staff", actor: user });
            expect(first.created).toBe(true);
            expect(first.invoice.number).toMatch(/^F/);
            expect(first.invoice.total).toBe(dine.total);
            invoiceNumber = first.invoice.number;
            const second = await L.invoices.issueInvoice(dine.orderId, fiscal(), { kind: "staff", actor: user });
            expect(second).toMatchObject({ created: false, invoice: { number: invoiceNumber } });
            expect(await L.prisma.hospitalityInvoice.count({ where: { orderId: dine.orderId } })).toBe(1);
            const listed = await L.invoices.invoicesOfOrder(dine.orderId, user);
            expect(JSON.stringify(listed)).toContain(invoiceNumber);
        });

        it("gives back the wine with a rectifying invoice, and the card gives back its points", async () => {
            const refundId = randomUUID();
            const input = L.tillSchemas.refundInput.parse({ id: refundId, orderId: dine.orderId, method: "cash", amount: 2000, lineIds: [dine.wine], reason: "Corked" });
            const done = await L.refunds.refund(input, user, approve);
            expect(done.left).toBe(dine.total - 2000);
            // A retry gives nothing twice.
            expect((await L.refunds.refund(input, user, approve)).left).toBe(dine.total - 2000);
            const rect = await L.prisma.hospitalityInvoice.findMany({ where: { orderId: dine.orderId, kind: { not: "full" } } });
            expect(rect).toHaveLength(1);
            expect(rect[0]).toMatchObject({ refundId, total: -2000 });
            const ledger = await L.prisma.hospitalityLoyaltyEntry.findMany({ where: { customerId } });
            expect(ledger.reduce((s, e) => s + e.amount, 0)).toBe(39);
            const checks = await L.refunds.readPaidChecks(venue.id);
            expect(checks.find((c) => c.id === dine.orderId)).toMatchObject({ refunded: 2000, invoiceNo: invoiceNumber });
        });

        it("reopens the check onto a new one, giving back the rest with its own rectifying invoice", async () => {
            const newOrderId = randomUUID();
            const { orderId } = await L.refunds.reopenOrder(L.tillSchemas.reopenInput.parse({ orderId: dine.orderId, newOrderId, reason: "Wrong table" }), user, approve);
            expect(orderId).toBe(newOrderId);
            const fresh = await L.prisma.hospitalityOrder.findUniqueOrThrow({ where: { id: newOrderId }, include: { lines: true } });
            expect(fresh).toMatchObject({ status: "open", reopenedFrom: dine.orderId, customerId });
            // Everything but the wine given back: the paella, the set menu with its two dishes, the flan.
            expect(fresh.lines).toHaveLength(5);
            expect(fresh.lines.every((l) => l.stockAt !== null)).toBe(true);
            const rect = await L.prisma.hospitalityInvoice.findMany({ where: { orderId: dine.orderId, kind: { not: "full" } } });
            expect(rect).toHaveLength(2);
            const ledger = await L.prisma.hospitalityLoyaltyEntry.findMany({ where: { customerId } });
            expect(ledger.reduce((s, e) => s + e.amount, 0)).toBe(0);
            // The new check is paid again, by card: its stock was taken with the first.
            const paid = await L.till.pay(L.tillSchemas.payInput.parse({ orderId: newOrderId, payments: [{ id: randomUUID(), method: "card", amount: dine.total - 2000, tip: 200 }] }), user);
            expect(paid.closed).toBe(true);
            expect(await riceOnHand()).toBe(menu.riceLevel);
        });

        it("keeps every invoice as it was issued", async () => {
            await expect(L.prisma.hospitalityInvoice.updateMany({ where: { orderId: dine.orderId }, data: { customerName: "x" } })).rejects.toThrow(/invoice cannot be changed/);
        });
    });

    const away = { orderId: randomUUID(), paymentId: randomUUID() };

    describe("4. a delivery to the door, and the Z", () => {
        it("takes a delivery with a fee, moves it through the kitchen and out with a driver, and collects at the door", async () => {
            await L.delivery.saveTerms(L.deliverySchemas.deliveryTermsInput.parse({ venueId: venue.id, fee: 250, freeOver: 0, minimum: 0 }), user);
            const details = L.deliverySchemas.deliveryDetails.parse({ name: "Pedro", phone: "611 22 33 44", street: "Calle Feria", number: "12", payment: "cash", changeFor: 5000 });
            await L.orders.openOrder(L.orderSchemas.openOrderInput.parse({ id: away.orderId, venueId: venue.id, tableId: null, delivery: details }), user);
            await L.orders.addLines(L.orderSchemas.addLinesInput.parse({ orderId: away.orderId, lines: [{ id: randomUUID(), productId: menu.paella, quantity: 2 }] }), user);
            const row = await L.prisma.hospitalityDelivery.findUniqueOrThrow({ where: { orderId: away.orderId } });
            expect(row.feeLineId).not.toBeNull();
            const fee = await L.prisma.hospitalityOrderLine.findUniqueOrThrow({ where: { id: row.feeLineId! } });
            expect(fee).toMatchObject({ unitPrice: 250, status: "served" });

            await L.orders.fireLines(away.orderId, null, user);
            expect((await L.prisma.hospitalityDelivery.findUniqueOrThrow({ where: { orderId: away.orderId } })).status).toBe("kitchen");
            menu.riceLevel -= 500;
            expect(await riceOnHand()).toBe(menu.riceLevel);
            const cooking = await L.prisma.hospitalityOrderLine.findMany({ where: { orderId: away.orderId, status: "sent" }, select: { id: true } });
            await L.till.markLines(cooking.map((l) => l.id), true, user);
            expect((await L.prisma.hospitalityDelivery.findUniqueOrThrow({ where: { orderId: away.orderId } })).status).toBe("ready");

            const collect = (p: Parameters<typeof L.till.collectAtDoor>[0]) => L.till.collectAtDoor(p, user);
            await expect(L.delivery.moveDelivery({ orderId: away.orderId, from: "ready", to: "out" }, user, collect)).rejects.toMatchObject({ key: "delivery.noDriver" });
            await L.delivery.assignDriver(away.orderId, people.luis, user);
            await L.delivery.moveDelivery({ orderId: away.orderId, from: "ready", to: "out" }, user, collect);
            await L.delivery.moveDelivery({ orderId: away.orderId, from: "out", to: "delivered", paymentId: away.paymentId }, user, collect);
            const order = await L.prisma.hospitalityOrder.findUniqueOrThrow({ where: { id: away.orderId }, include: { payments: true } });
            expect(order).toMatchObject({ status: "paid", total: 3250, channel: "delivery" });
            expect(order.payments[0]).toMatchObject({ id: away.paymentId, driverId: people.luis, method: "cash", amount: 3250, tendered: 5000 });
            const board = await L.delivery.readDeliveryBoard(venue.id);
            expect(JSON.stringify(board)).toContain(away.orderId);
        });

        it("shows the driver's cash and the channels on the X, and closes the Z with the tips pooled", async () => {
            const x = await L.till.xReport(venue.id);
            expect(x).not.toBeNull();
            const report = x!.report;
            expect(report.drivers).toEqual([expect.objectContaining({ name: `Luis ${run}` })]);
            expect(report.channels.map((c) => c.channel)).toEqual(["dineIn", "delivery"]);
            expect(report.deliveryFees).toBe(250);
            expect(report.tips).toBe(500);
            // The first tip went back with the reopen; the one paid again is what the staff share.
            expect(report.tipsRefunded).toBe(300);
            expect(report.tipSplit.amount).toBe(200);
            const closed = await L.till.closeShift(venue.id, report.expected, user);
            expect(closed).toMatchObject({ difference: 0, zNumber: 1 });
            expect(closed.report.tipSplit.shares.length).toBeGreaterThan(0);
            const shift = await L.prisma.hospitalityShift.findUniqueOrThrow({ where: { id: closed.shiftId } });
            expect(shift.closedAt).toBeInstanceOf(Date);
            // A closed Z is never changed, and neither is what was paid in it.
            await expect(L.prisma.hospitalityShift.update({ where: { id: closed.shiftId }, data: { counted: 0 } })).rejects.toThrow(/closed record/);
            await expect(L.prisma.hospitalityPayment.updateMany({ where: { id: away.paymentId }, data: { tip: 1 } })).rejects.toThrow(/closed Z/);
            expect(await L.till.reprintZ(closed.shiftId, user)).toBeDefined();
        });
    });

    describe("5. the time clock", () => {
        it("clocks a person in, on a break, back and out with their PIN, and corrects one by amendment", async () => {
            const t0 = Date.now() - 4 * 3_600_000;
            const step = (kind: string, at: number, pin?: string) =>
                L.clock.clock(L.clockSchemas.clockInput.parse({ id: randomUUID(), venueId: venue.id, staffId: people.luis, kind, pin }), user, at);
            await expect(step("in", t0)).rejects.toMatchObject({ key: "clock.pinNeeded" });
            await expect(step("in", t0, "1111")).rejects.toMatchObject({ key: "staff.wrongPin" });
            const inn = await step("in", t0, "4826");
            expect(inn).toMatchObject({ kind: "in", verified: true, replayed: false });
            await step("breakStart", t0 + 3_600_000, "4826");
            await step("breakEnd", t0 + 4_000_000, "4826");
            await expect(step("in", t0 + 4_100_000, "4826")).rejects.toMatchObject({ key: "clock.refused.alreadyIn" });
            const out = await step("out", t0 + 3 * 3_600_000, "4826");
            const amended = await L.clock.amend(
                L.clockSchemas.amendInput.parse({ venueId: venue.id, staffId: people.luis, action: "move", targetId: out.id, at: new Date(t0 + 3.5 * 3_600_000).toISOString(), reason: "Forgot to clock out" }),
                user
            );
            expect(amended.id).toMatch(/[0-9a-f-]{36}/);
            const board = await L.clock.readClockBoard(user, venue.id);
            expect(JSON.stringify(board)).toContain(`Luis ${run}`);
            const cv = await L.clock.clockVenue(user, venue.id);
            const month = new Date().toISOString().slice(0, 7);
            const sheet = await L.clock.monthReport(cv!, month, people.luis);
            expect(JSON.stringify(sheet)).toContain(`Luis ${run}`);
        });

        it("refuses to change or remove a clocking or an amendment in the database itself", async () => {
            const event = await L.prisma.hospitalityClockEvent.findFirstOrThrow({ where: { venueId: venue.id } });
            await expect(L.prisma.hospitalityClockEvent.update({ where: { id: event.id }, data: { kind: "out" } })).rejects.toThrow(/kept four years/);
            await expect(L.prisma.hospitalityClockEvent.delete({ where: { id: event.id } })).rejects.toThrow(/kept four years/);
            await expect(L.prisma.hospitalityClockAmendment.deleteMany({ where: { venueId: venue.id } })).rejects.toThrow(/kept four years/);
        });
    });

    let slug = "";

    describe("6. ordering from the table", () => {
        let token = "";
        const phone = `phone-${run}-0123456789`;
        const rounds = { kept: randomUUID(), turned: randomUUID() };

        it("needs the guest menu on, then gives every table its link", async () => {
            await expect(L.selfOrder.setSelfOrder(venue.id, { enabled: true }, user)).rejects.toMatchObject({ key: "selfOrder.needsMenu" });
            await L.publicMenu.setMenuEnabled(venue.id, true, user);
            const settings = await L.selfOrder.setSelfOrder(venue.id, { enabled: true, approval: true }, user);
            expect(settings.enabled).toBe(true);
            const link = settings.rooms[0]!.tables.find((t) => t.id === venue.tables[1])!.link;
            token = link.split("/").pop()!;
            expect(token).toMatch(L.selfOrderModel.TABLE_TOKEN);
            const page = await L.selfOrder.readTableMenu(token);
            expect(JSON.stringify(page)).toContain(`Paella ${run}`);
        });

        it("takes a guest's round, the waiter accepts it into the kitchen, and rejects another", async () => {
            const round = (id: string) => L.selfOrderModel.guestRoundInput.parse({ id, name: "Mesa 2", lines: [{ productId: menu.flan, quantity: 2, note: "Two spoons" }] });
            const sent = await L.selfOrder.submitTableRound(token, phone, round(rounds.kept));
            expect(sent).toMatchObject({ ok: true, round: { state: "received" } });
            const queue = await L.selfOrder.readGuestQueue(venue.id);
            expect(JSON.stringify(queue)).toContain(rounds.kept);
            const { orderId, fired } = await L.selfOrder.acceptGuestRound(rounds.kept, user);
            expect(fired).toHaveLength(1);
            const line = await L.prisma.hospitalityOrderLine.findUniqueOrThrow({ where: { id: fired[0] } });
            expect(line).toMatchObject({ orderId, status: "sent", quantity: 2, note: "Two spoons" });
            expect((await L.prisma.hospitalityOrder.findUniqueOrThrow({ where: { id: orderId } })).tableId).toBe(venue.tables[1]);

            const other = await L.selfOrder.submitTableRound(token, phone, round(rounds.turned));
            expect(other.ok).toBe(true);
            await L.selfOrder.rejectGuestRound(rounds.turned, "Kitchen closing", user);
            const status = await L.selfOrder.readTableStatus(token, phone);
            expect(status!.rounds.find((r) => r.id === rounds.turned)).toMatchObject({ state: "rejected", reason: "Kitchen closing" });
            // The table's check stays open with the accepted round on it.
            expect((await L.prisma.hospitalityOrder.findUniqueOrThrow({ where: { id: orderId } })).status).toBe("open");
        });

        it("answers the waiter's call from the table", async () => {
            await L.selfOrder.callFromTable(token, phone, "bill");
            const status = await L.selfOrder.readTableStatus(token, phone);
            expect(status!.calls.bill).toBe(true);
        });
    });

    describe("7. the guest menu", () => {
        it("reads the venue's menu by its slug, and nothing once it is off", async () => {
            const link = await L.publicMenu.menuLink(venue.id);
            slug = link.link.split("/").pop()!;
            L.publicMenu.forgetPublicMenus();
            const read = await L.publicMenu.readPublicMenu(slug);
            expect(read).not.toBeNull();
            const text = JSON.stringify(read);
            expect(text).toContain(`Paella ${run}`);
            expect(text).toContain(`Bar ${run}`);
            await L.publicMenu.setMenuEnabled(venue.id, false, user);
            L.publicMenu.forgetPublicMenus();
            expect(await L.publicMenu.readPublicMenu(slug)).toBeNull();
            await L.publicMenu.setMenuEnabled(venue.id, true, user);
        });
    });

    describe("8. reports", () => {
        it("adds up today's sales for the venue", async () => {
            const report = await L.reports.readReport(L.reportRanges.reportInput.parse({ venueId: venue.id, preset: "today" }));
            expect(report).not.toBeNull();
            const text = JSON.stringify(report);
            expect(text).toContain(`Paella ${run}`);
        });

        it("adds up every venue at once", async () => {
            const all = await L.reports.readAllVenues(L.reportRanges.reportInput.parse({ all: true, preset: "today" }));
            expect(all).not.toBeNull();
            expect(JSON.stringify(all)).toContain(`Bar ${run}`);
        });

        it("lists the invoices issued in the book", async () => {
            const book = await L.invoices.readInvoiceBook(L.reportRanges.reportInput.parse({ venueId: venue.id, preset: "today" }));
            expect(JSON.stringify(book)).toMatch(/"F\d{4}/);
        });
    });

    describe("9. the rest of a service", () => {
        const line = (productId: string, over: Record<string, unknown> = {}) => ({ id: randomUUID(), productId, quantity: 1, ...over });
        const add = (orderId: string, lines: Array<Record<string, unknown>>) => L.orders.addLines(L.orderSchemas.addLinesInput.parse({ orderId, lines }), user);
        const open = (tableId: string | null, over: Record<string, unknown> = {}) => L.orders.openOrder(L.orderSchemas.openOrderInput.parse({ id: randomUUID(), venueId: venue.id, tableId, ...over }), user);
        const orderOf = (id: string) => L.prisma.hospitalityOrder.findUniqueOrThrow({ where: { id }, include: { lines: true, payments: true } });
        const cash = (orderId: string, amount: number, over: Record<string, unknown> = {}) => L.till.pay(L.tillSchemas.payInput.parse({ orderId, payments: [{ id: randomUUID(), method: "cash", amount, ...over }] }), user);
        const noApproval = async () => null;

        it("opens the next shift, and moves cash in, out, to the safe and opens the drawer for nothing", async () => {
            await L.till.startShift(venue.id, 10000, user);
            for (const kind of ["in", "out", "drop"] as const) {
                await L.till.moveCash(L.tillSchemas.cashMoveInput.parse({ id: randomUUID(), venueId: venue.id, kind, amount: 1000, reason: "Change" }), user);
            }
            const drawer = await L.till.openDrawerNoSale(L.tillSchemas.noSaleInput.parse({ id: randomUUID(), venueId: venue.id, reason: "Change for a note" }), user);
            expect(drawer.drawer).toBe("printed");
            const x = await L.till.xReport(venue.id);
            expect(x!.report).toMatchObject({ cashIn: 1000, cashOut: 1000, drops: { count: 1, amount: 1000 } });
        });

        it("closes a check given away whole with nothing paid, and refuses a 0 on a check with something on it", async () => {
            const orderId = await open(venue.tables[2]!);
            // Nothing on it yet: an empty check is not closed with a ticket number.
            await expect(cash(orderId, 0)).rejects.toThrow();
            await add(orderId, [line(menu.flan)]);
            await expect(cash(orderId, 0)).rejects.toThrow();
            await L.till.setDiscount(L.tillSchemas.discountInput.parse({ orderId, discount: { kind: "percent", value: 10_000, reason: "Invitation" } }), user, noApproval);
            const paid = await cash(orderId, 0);
            expect(paid).toMatchObject({ closed: true, due: 0 });
            expect(paid.ticketNo).toBeTruthy();
            const order = await orderOf(orderId);
            expect(order).toMatchObject({ status: "paid", total: 0 });
            expect(order.payments).toHaveLength(0);
        });

        it("gives a discount on the check and on a line and takes both off again", async () => {
            const orderId = await open(venue.tables[2]!, { covers: 3 });
            const paella = line(menu.paella);
            await add(orderId, [paella, line(menu.wine), line(menu.flan)]);
            await L.till.setDiscount(L.tillSchemas.discountInput.parse({ orderId, discount: { kind: "percent", value: 1000, reason: "Regulars" } }), user, noApproval);
            await L.till.setDiscount(L.tillSchemas.discountInput.parse({ orderId, lineId: paella.id, discount: { kind: "amount", value: 200, reason: "Late" } }), user, noApproval);
            let order = await orderOf(orderId);
            expect(order.discount).toMatchObject({ kind: "percent", value: 1000 });
            expect(order.lines.find((l) => l.id === paella.id)!.discount).toMatchObject({ kind: "amount", value: 200 });
            await L.till.setDiscount(L.tillSchemas.discountInput.parse({ orderId, discount: null }), user, noApproval);
            await L.till.setDiscount(L.tillSchemas.discountInput.parse({ orderId, lineId: paella.id, discount: null }), user, noApproval);
            order = await orderOf(orderId);
            expect(order.discount).toBeNull();
            expect(order.lines.find((l) => l.id === paella.id)!.discount).toBeNull();
            await L.orders.setCovers(orderId, 4, user);
            await L.orders.setAllergies(L.orderSchemas.allergiesInput.parse({ orderId, allergies: ["gluten", "milk"] }), user);
            await L.orders.setLineSeat(L.orderSchemas.lineSeatInput.parse({ lineId: paella.id, seat: 2 }), user);
            order = await orderOf(orderId);
            expect(order).toMatchObject({ covers: 4, allergies: ["gluten", "milk"] });

            // Sent, then one taken off with a reason, put back, and the paella made again.
            const wine = order.lines.find((l) => l.productId === menu.wine)!;
            await L.orders.fireLines(orderId, null, user);
            menu.riceLevel -= 250;
            await L.orders.removeLine(wine.id, user, undefined, "Spilled", approve);
            expect((await L.prisma.hospitalityOrderLine.findUniqueOrThrow({ where: { id: wine.id } })).status).toBe("void");
            await L.orders.restoreLine(wine.id, user);
            expect((await L.prisma.hospitalityOrderLine.findUniqueOrThrow({ where: { id: wine.id } })).status).toBe("sent");
            const remake = await L.orders.remakeLine(L.orderSchemas.remakeInput.parse({ id: randomUUID(), lineId: paella.id, reason: "Dropped" }), user);
            expect(remake.fired).toHaveLength(1);
            menu.riceLevel -= 250;
            const waste = await L.prisma.hospitalityStockMovement.findMany({ where: { venueId: venue.id, orderId, kind: "waste" } });
            expect(waste.map((m) => m.quantity)).toEqual([-250]);
            expect(await riceOnHand()).toBe(menu.riceLevel);

            // A pending line comes off with no trace; a new one deleted outright.
            const late = line(menu.flan);
            await add(orderId, [late]);
            await L.orders.removeLine(late.id, user);
            expect(await L.prisma.hospitalityOrderLine.findUnique({ where: { id: late.id } })).toBeNull();
            await L.till.markBilled(orderId, user);
            expect((await orderOf(orderId)).status).toBe("billed");
            expect(await L.printing.printBill(orderId, user, false)).toBe("printed");
        });

        it("splits a line onto another table, moves that check and writes it off as a walk-out", async () => {
            const orderId = await open(venue.tables[3]!);
            const paellas = line(menu.flan, { quantity: 3 });
            await add(orderId, [paellas]);
            const target = randomUUID();
            const moved = await L.orders.splitOrder(L.orderSchemas.splitInput.parse({ orderId, tableId: venue.tables[0], targetOrderId: target, lines: [{ lineId: paellas.id, quantity: 1, newLineId: randomUUID() }] }), user);
            expect(moved).toBe(target);
            expect((await orderOf(orderId)).lines.find((l) => l.id === paellas.id)!.quantity).toBe(2);
            const preview = await L.orders.previewMove(target, venue.tables[1]!, user);
            expect(preview).toBeDefined();
            await L.orders.markTableClean(venue.tables[0]!, user);
            const lost = await L.refunds.walkOut(L.tillSchemas.walkOutInput.parse({ orderId: target, reason: "Ran off" }), user, approve);
            expect(lost.lost).toBe(500);
            const walked = await orderOf(target);
            expect(walked.status).toBe("walkout");
            await expect(L.prisma.hospitalityOrderLine.updateMany({ where: { orderId: target }, data: { quantity: 9 } })).rejects.toThrow(/closed order cannot be changed/);
            // The rest goes away with nothing sent: no approval needed.
            await L.orders.voidOrder(L.orderSchemas.voidInput.parse({ orderId, reason: "" }), user, approve);
            expect((await orderOf(orderId)).status).toBe("void");
        });

        it("numbers a takeaway, calls it when the kitchen bumps it, and the customer asks for an invoice from the receipt", async () => {
            const orderId = await open(null, { takeaway: true });
            const order = await orderOf(orderId);
            expect(order.pickupNo).toBeGreaterThan(0);
            await add(orderId, [line(menu.paella)]);
            const fired = await L.orders.fireLines(orderId, null, user);
            menu.riceLevel -= 250;
            await L.kitchenPass.serveLines(fired, false, user);
            await L.till.markLines(fired, true, user);
            expect((await orderOf(orderId)).readyAt).toBeInstanceOf(Date);
            await L.pickup.callOrder(orderId, false, user);
            await L.pickup.callOrder(orderId, true, user);
            const calling = await L.pickup.readCalling(venue.id);
            expect(JSON.stringify(calling)).toContain(String(order.pickupNo));
            await L.display.showOnDisplay({ venueId: venue.id, screen: 1, orderId, amount: 1500 }, user);
            expect(await L.display.readDisplay(venue.id, 1)).not.toBeNull();
            await L.display.clearDisplay({ venueId: venue.id, screen: 1, orderId }, user);
            const paid = await L.till.pay(L.tillSchemas.payInput.parse({ orderId, payments: [{ id: randomUUID(), method: "bizum", amount: 1500 }] }), user);
            expect(paid.closed).toBe(true);
            await L.pickup.collectOrder(orderId, true, user);
            expect(await L.printing.printReceipt(orderId, user, false)).toBe("printed");
            const token = await L.printing.receiptToken(orderId);
            expect(await L.printing.readReceipt(token)).not.toBeNull();
            const offer = await L.invoices.invoiceOffer(token);
            expect(offer).not.toBeNull();
            const invoice = await L.invoices.requestInvoice(token, L.invoiceSchemas.customerInput.parse({ name: "Guest SL", taxId: "A58818501", address: "Plaza 3", postcode: "28013", city: "Madrid" }));
            expect(invoice.total).toBe(1500);
            expect(await L.invoices.invoicePage(invoice.token)).not.toBeNull();
        });

        it("spends points as a reward on a check, takes it off, and spends it when paid", async () => {
            const orderId = await open(venue.tables[3]!);
            await add(orderId, [line(menu.wine)]);
            await L.customers.attachCustomer(L.customerSchemas.attachInput.parse({ orderId, customerId }), user);
            const balance = (await L.prisma.hospitalityLoyaltyEntry.findMany({ where: { customerId } })).reduce((s, e) => s + e.amount, 0);
            expect(balance).toBe(39);
            const reward = await L.loyalty.redeem(L.customerSchemas.redeemInput.parse({ kind: "points", orderId, points: 20 }), user);
            expect(reward.units).toBe(20);
            expect((await orderOf(orderId)).discount).not.toBeNull();
            await L.loyalty.cancelReward(orderId, user);
            const off = await orderOf(orderId);
            expect(off).toMatchObject({ discount: null, rewardKind: "", rewardUnits: 0 });
            const again = await L.loyalty.redeem(L.customerSchemas.redeemInput.parse({ kind: "points", orderId, points: 20 }), user);
            const due = 2000 - again.value;
            const paid = await L.till.pay(L.tillSchemas.payInput.parse({ orderId, payments: [{ id: randomUUID(), method: "card", amount: due }] }), user);
            expect(paid.closed).toBe(true);
            const after = (await L.prisma.hospitalityLoyaltyEntry.findMany({ where: { customerId } })).reduce((s, e) => s + e.amount, 0);
            expect(after).toBe(39 - 20 + Math.floor(due / 100));
            const history = await L.customers.customerHistory(L.customerSchemas.customerOnly.parse({ venueId: venue.id, customerId }), user);
            expect(history.name).toBe("Lucía");
        });

        it("charges a check to a tab and settles the tab", async () => {
            const accountId = randomUUID();
            await L.accounts.saveAccount(L.tillSchemas.accountInput.parse({ id: accountId, venueId: venue.id, name: "Ayuntamiento", limit: 10000 }), user);
            const orderId = await open(null, { label: "Barra" });
            await add(orderId, [line(menu.flan)]);
            await L.till.pay(L.tillSchemas.payInput.parse({ orderId, payments: [{ id: randomUUID(), method: "account", amount: 500, accountId }] }), user);
            expect((await L.accounts.readAccounts(venue.id)).find((a) => a.id === accountId)).toMatchObject({ owed: 500 });
            await L.accounts.settleAccount(L.tillSchemas.settleInput.parse({ id: randomUUID(), accountId, method: "cash", amount: 500 }), user);
            expect((await L.accounts.readAccounts(venue.id)).find((a) => a.id === accountId)).toMatchObject({ owed: 0 });
        });

        it("prices by area and promotion, with a service charge and a product schedule", async () => {
            const room = await L.prisma.hospitalityRoom.findFirstOrThrow({ where: { venueId: venue.id } });
            await L.pricingAdmin.saveArea(L.pricingSchemas.areaInput.parse({ venueId: venue.id, name: "Terraza", surchargeKind: "percent", surchargeValue: 1000, roomIds: [room.id] }), user);
            const area = await L.prisma.hospitalityArea.findFirstOrThrow({ where: { venueId: venue.id } });
            await L.pricingAdmin.setAreaPrices(L.pricingSchemas.areaPricesInput.parse({ areaId: area.id, prices: [{ productId: menu.flan, price: 600 }] }), user);
            await L.pricingAdmin.savePromotion(L.pricingSchemas.promotionInput.parse({ venueId: venue.id, promotion: { name: "Wine week", kind: "percent", value: 1000, productIds: [menu.wine] } }), user);
            await L.pricingAdmin.saveCharges(L.pricingSchemas.chargesInput.parse({ venueId: venue.id, serviceBp: 500, promoStacking: "best", timeZone: "Europe/Madrid" }), user);
            await L.pricingAdmin.setSchedule(menu.flan, { days: [], from: null, to: null, channels: [] }, user.id);
            await L.pricingAdmin.setSchedule(menu.flan, null, user.id);
            const pricing = await L.pricingAdmin.readPricing(venue.id);
            expect(JSON.stringify(pricing)).toContain("Wine week");

            // Table 2 still has the guests' check from before the charge: a new one copies it.
            const orderId = await open(venue.tables[3]!);
            const flan = line(menu.flan);
            const wine = line(menu.wine);
            await add(orderId, [flan, wine]);
            const order = await orderOf(orderId);
            expect(order.serviceBp).toBe(500);
            expect(order.lines.find((l) => l.id === flan.id)).toMatchObject({ unitPrice: 600 });
            expect(order.lines.find((l) => l.id === wine.id)!.promoOff).toBeGreaterThan(0);
            const view = await L.orders.readService(venue.id);
            const due = view.orders.find((o) => o.id === orderId)!.totals.total;
            expect((await cash(orderId, due)).closed).toBe(true);
            await L.pricingAdmin.saveCharges(L.pricingSchemas.chargesInput.parse({ venueId: venue.id, serviceBp: 0, promoStacking: "best", timeZone: "Europe/Madrid" }), user);
            await L.pricingAdmin.deleteArea(area.id, user);
        });

        it("books a table and seats the party on it", async () => {
            const id = randomUUID();
            await L.reservations.saveReservation(L.reservationRules.reservationInput.parse({ id, venueId: venue.id, kind: "booking", name: "García", phone: "600112233", partySize: 4, at: new Date(Date.now() + 3_600_000).toISOString() }), user);
            const waiting = randomUUID();
            await L.reservations.saveReservation(L.reservationRules.reservationInput.parse({ id: waiting, venueId: venue.id, kind: "waitlist", name: "López", partySize: 2, quotedMinutes: 20 }), user);
            await L.reservations.setReservationStatus(L.reservationRules.reservationStatusInput.parse({ id: waiting, status: "cancelled" }), user);
            const list = await L.reservations.readReservations(venue.id);
            expect(JSON.stringify(list)).toContain("García");
            const orderId = randomUUID();
            const seated = await L.reservations.seatReservation(L.reservationRules.seatInput.parse({ id, tableId: venue.tables[0], orderId }), user);
            expect(seated.orderId).toBe(orderId);
            expect(await orderOf(orderId)).toMatchObject({ covers: 4, status: "open" });
            await L.orders.voidOrder(L.orderSchemas.voidInput.parse({ orderId, reason: "" }), user, approve);
        });

        it("orders rice from a supplier, receives it, and counts the store", async () => {
            const supplierId = await L.purchasing.saveSupplier(L.stockSchemas.supplierInput.parse({ id: null, name: `Arrocería ${run}` }));
            const purchaseId = randomUUID();
            await L.purchasing.savePurchase(L.stockSchemas.purchaseInput.parse({ id: purchaseId, venueId: venue.id, supplierId, lines: [{ itemId: menu.rice, quantity: 2000, unitCost: 3 }] }), user);
            const draft = await L.purchasing.readPurchase(purchaseId);
            await L.purchasing.setPurchaseStatus(purchaseId, "sent", draft!.version, user);
            const sent = await L.purchasing.readPurchase(purchaseId);
            const received = await L.purchasing.receivePurchase(L.stockSchemas.receiveInput.parse({ id: purchaseId, deliveryId: randomUUID(), version: sent!.version, lines: [{ lineId: sent!.lines[0]!.id, quantity: 2000, unitCost: 3 }] }), user);
            expect(received.status).toBe("received");
            menu.riceLevel += 2000;
            expect(await riceOnHand()).toBe(menu.riceLevel);

            const countId = randomUUID();
            await L.stock.startCount({ id: countId, venueId: venue.id, category: "" }, user);
            await L.stock.setCounted({ id: countId, itemId: menu.rice, counted: menu.riceLevel - 100 });
            const applied = await L.stock.applyCount(countId, user);
            expect(applied.value).toBeLessThan(0);
            menu.riceLevel -= 100;
            expect(await riceOnHand()).toBe(menu.riceLevel);
            await L.stock.recordMovement(L.stockSchemas.movementInput.parse({ id: randomUUID(), venueId: venue.id, itemId: menu.rice, kind: "waste", quantity: 50, reason: "Wet" }), user);
            menu.riceLevel -= 50;
            expect(await riceOnHand()).toBe(menu.riceLevel);
            await expect(L.prisma.hospitalityStockMovement.deleteMany({ where: { venueId: venue.id } })).rejects.toThrow(/stock movement cannot be changed/);
            const movements = await L.stock.readMovements(L.stockSchemas.movementQuery.parse({ venueId: venue.id }));
            expect(movements!.movements.length).toBeGreaterThan(5);
            const items = await L.stock.readItems(L.stockSchemas.itemQuery.parse({ venueId: venue.id }));
            expect(JSON.stringify(items)).toContain(`Arroz ${run}`);
            const costs = await L.stock.recipeOverview(venue.id, `Paella ${run}`, 10);
            expect(costs!.rows[0]!.cost).toBeGreaterThan(0);
        });

        it("sends a word from the floor to the kitchen, which acknowledges it", async () => {
            const id = randomUUID();
            await L.kitchenMessages.sendMessage(venue.id, L.kitchenSchemas.messageInput.parse({ id, venueId: venue.id, from: "floor", to: "kitchen", body: "Table 3 is in a hurry" }), user);
            await L.kitchenMessages.ackMessage(id, user);
            const pass = await L.kitchenPass.readPass(venue.id);
            expect(pass).toBeDefined();
            expect(await L.kitchenPass.readPace(venue.id, null)).toBeDefined();
        });

        it("takes a round from the counter kiosk to the till", async () => {
            const kiosk = { id: randomUUID(), name: "Kiosk", device: true, venueId: venue.id, role: "kiosk" as const };
            await L.selfOrder.setSelfOrder(venue.id, { approval: false }, user);
            const menuView = await L.selfOrder.readKioskMenu(kiosk);
            expect(JSON.stringify(menuView)).toContain(`Flan ${run}`);
            const roundId = randomUUID();
            const sent = await L.selfOrder.submitKioskRound(kiosk, L.selfOrderModel.guestRoundInput.parse({ id: roundId, lines: [{ productId: menu.flan, quantity: 1 }] }));
            expect(sent.ok).toBe(true);
            const [view] = await L.selfOrder.readKioskRounds(kiosk, [roundId]);
            expect(view!.pickupNo).toBeGreaterThan(0);
            const round = await L.prisma.hospitalityGuestRound.findUniqueOrThrow({ where: { id: roundId } });
            expect(round.orderId).not.toBeNull();
            const order = await orderOf(round.orderId!);
            const due = order.lines.reduce((s, l) => s + l.unitPrice * l.quantity, 0);
            expect((await cash(order.id, due)).closed).toBe(true);
            await L.selfOrder.setSelfOrder(venue.id, { approval: true }, user);
        });

        it("forgets a customer who asks, keeping the record of what they bought", async () => {
            const forgotten = randomUUID();
            await L.customers.saveCustomer(L.customerSchemas.customerInput.parse({ id: forgotten, venueId: venue.id, name: "Borrar", phone: "699 00 00 00", email: "x@example.test" }), user);
            await L.customers.eraseCustomer(L.customerSchemas.customerOnly.parse({ venueId: venue.id, customerId: forgotten }), user);
            const row = await L.prisma.hospitalityCustomer.findUniqueOrThrow({ where: { id: forgotten } });
            expect(row).toMatchObject({ name: "", phone: "", email: "" });
            expect(row.erasedAt).toBeInstanceOf(Date);
            const csv = await L.customers.exportCustomers(venue.id, user);
            expect(csv.csv).not.toContain("Borrar");
        });

        it("closes the second Z with everything on it, and the reports read it all", async () => {
            const open = await L.prisma.hospitalityOrder.findMany({ where: { venueId: venue.id, status: { in: ["open", "billed"] } }, select: { id: true } });
            for (const o of open) await L.orders.voidOrder(L.orderSchemas.voidInput.parse({ orderId: o.id, reason: "End of night" }), user, approve);
            const x = await L.till.xReport(venue.id);
            const closed = await L.till.closeShift(venue.id, x!.report.expected + 100, user);
            expect(closed).toMatchObject({ zNumber: 2, difference: 100, printed: "printed" });
            const report = await L.reports.readReport(L.reportRanges.reportInput.parse({ venueId: venue.id, preset: "today" }));
            expect(report).not.toBeNull();
            const stockReport = await L.stockReports.readStockReport(L.reportRanges.reportInput.parse({ venueId: venue.id, preset: "today" }));
            expect(JSON.stringify(stockReport)).toContain(`Arroz ${run}`);
            const book = await L.invoices.readInvoiceBook(L.reportRanges.reportInput.parse({ venueId: venue.id, preset: "today" }));
            expect(book!.invoices.length).toBe(4);
        });
    });

    describe("10. the menu's admin and a linked device", () => {
        it("raises a category's prices, undoes it, sells a dish out at one venue, imports and exports the menu", async () => {
            const products = await L.prisma.hospitalityProduct.findMany({ where: { id: { in: [menu.paella, menu.wine, menu.flan] } }, select: { id: true, price: true } });
            const applied = await L.catalog.applyBulkPrice(L.schemas.bulkPriceApplyInput.parse({ kind: "percent", value: 1000, rule: "none", seen: products }), user);
            expect(applied.changed).toBe(3);
            expect((await L.prisma.hospitalityProduct.findUniqueOrThrow({ where: { id: menu.flan } })).price).toBe(550);
            const undone = await L.catalog.undoPriceChange(applied.changeId!, user);
            expect(undone).toMatchObject({ reverted: 3, kept: 0 });
            expect((await L.prisma.hospitalityProduct.findUniqueOrThrow({ where: { id: menu.flan } })).price).toBe(500);
            await expect(L.prisma.hospitalityCatalogChange.deleteMany({ where: { id: applied.changeId! } })).rejects.toThrow(/closed record/);

            await L.catalog.setAvailability(menu.flan, venue.id, false, user.id);
            const orderId = await L.orders.openOrder(L.orderSchemas.openOrderInput.parse({ id: randomUUID(), venueId: venue.id, tableId: null, takeaway: true }), user);
            await expect(L.orders.addLines(L.orderSchemas.addLinesInput.parse({ orderId, lines: [{ id: randomUUID(), productId: menu.flan, quantity: 1 }] }), user)).rejects.toMatchObject({ key: "orders.soldOutNamed" });
            await L.catalog.setAvailability(menu.flan, venue.id, true, user.id);
            await L.orders.voidOrder(L.orderSchemas.voidInput.parse({ orderId, reason: "" }), user, approve);

            const imported = await L.catalog.importCatalog(`Category,Name,Price\nImport ${run},Croquetas ${run},650\nImport ${run},Bravas ${run},550\n`, user);
            expect(imported.created).toBe(2);
            const again = await L.catalog.importCatalog(`Category,Name,Price\nImport ${run},Croquetas ${run},700\n`, user);
            expect(again.updated).toBe(1);
            const csv = await L.catalog.exportCatalog();
            expect(csv).toContain(`Croquetas ${run}`);
            const bravas = await L.prisma.hospitalityProduct.findFirstOrThrow({ where: { name: `Bravas ${run}` } });
            await L.catalog.deleteProduct(bravas.id, user.id);
            expect(await L.prisma.hospitalityProduct.findUnique({ where: { id: bravas.id } })).toBeNull();

            const stocked = await L.stock.importItems(venue.id, [L.stockSchemas.importRowInput.parse({ name: `Aceite ${run}`, unit: "l", cost: 400, low: 2, par: 10, onHand: 8 })], user);
            expect(stocked.added).toBe(1);
        });

        it("links a device, which serves under a person's PIN and takes a payment as itself", async () => {
            const { deviceCode, userCode } = await L.devices.startLink();
            expect((await L.devices.pollLink(deviceCode)).answer).toBe("pending");
            await L.devices.approveLink({ userCode, venueId: venue.id, name: "Till 2", role: "pos" }, user.id);
            const polled = await L.devices.pollLink(deviceCode);
            expect(polled).toMatchObject({ answer: "approved", venueId: venue.id });
            const device = await L.devices.deviceFromToken(polled.token!);
            expect(device).toMatchObject({ name: "Till 2", role: "pos", venueId: venue.id });
            const till = { id: device!.id, name: device!.name, device: true, venueId: venue.id, role: device!.role };

            await L.catalog.saveVenue(L.schemas.venueInput.parse({ id: venue.id, name: `Bar ${run}`, businessName: `Hostelería ${run} SL`, taxId: "B12345674", address: "Calle Mayor 1, 28013 Madrid", staffMode: "pin" }), user);
            await expect(L.staff.takeOver({ staffId: people.luis, pin: "0000" }, till)).rejects.toMatchObject({ key: "staff.wrongPin" });
            expect(await L.staff.takeOver({ staffId: people.luis, pin: "4826" }, till)).toEqual({ name: `Luis ${run}` });
            const onDuty = await L.devices.deviceFromToken(polled.token!);
            expect(onDuty!.staff).toMatchObject({ id: people.luis });
            const waiter = { ...till, name: onDuty!.staff!.name, staffId: people.luis };

            await L.till.startShift(venue.id, 5000, waiter);
            const orderId = await L.orders.openOrder(L.orderSchemas.openOrderInput.parse({ id: randomUUID(), venueId: venue.id, tableId: venue.tables[2] }), waiter);
            await L.orders.addLines(L.orderSchemas.addLinesInput.parse({ orderId, lines: [{ id: randomUUID(), productId: menu.wine, quantity: 1 }] }), waiter);
            // The wine week's offer is still on: whatever the check comes to is what is paid.
            const due = (await L.orders.readService(venue.id)).orders.find((o) => o.id === orderId)!.totals.total;
            expect(due).toBe(1800);
            const paid = await L.till.pay(L.tillSchemas.payInput.parse({ orderId, payments: [{ id: randomUUID(), method: "card", amount: due }] }), waiter);
            expect(paid.closed).toBe(true);
            const order = await L.prisma.hospitalityOrder.findUniqueOrThrow({ where: { id: orderId }, include: { payments: true } });
            expect(order).toMatchObject({ waiterId: null, staffId: people.luis, waiterName: `Luis ${run}` });
            expect(order.payments[0]).toMatchObject({ byId: null, byName: `Luis ${run}` });
            const trail = await L.prisma.hospitalityAuditEvent.findMany({ where: { orderId }, select: { actorId: true, actorKind: true } });
            expect(trail.every((e) => e.actorId === null && e.actorKind === "device")).toBe(true);
            // Another venue's device finds nothing of this one.
            const stranger = { ...till, venueId: randomUUID() };
            await expect(L.orders.addLines(L.orderSchemas.addLinesInput.parse({ orderId, lines: [{ id: randomUUID(), productId: menu.wine, quantity: 1 }] }), stranger)).rejects.toMatchObject({ key: "orders.gone" });

            await L.staff.goOffDuty(waiter);
            await L.devices.revokeDevice(device!.id, user.id);
            expect(await L.devices.deviceFromToken(polled.token!)).toBeNull();
            const x = await L.till.xReport(venue.id);
            await L.till.closeShift(venue.id, x!.report.expected, waiter);
        });
    });

    describe("11. two screens at once", () => {
        const twice = <T,>(run: () => Promise<T>) => Promise.allSettled([run(), run()]);

        it("opens one shift when two tills open it together", async () => {
            const both = await twice(() => L.till.startShift(venue.id, 1000, user));
            expect(both.filter((r) => r.status === "fulfilled")).toHaveLength(1);
            expect(both.find((r) => r.status === "rejected")).toMatchObject({ reason: { key: "till.shiftOpen" } });
        });

        it("lands two waiters tapping the same free table on one check", async () => {
            const table = venue.tables[3]!;
            const ids = [randomUUID(), randomUUID()];
            const opened = await Promise.all(ids.map((id) => L.orders.openOrder(L.orderSchemas.openOrderInput.parse({ id, venueId: venue.id, tableId: table }), user)));
            expect(opened[0]).toBe(opened[1]);
            const live = await L.prisma.hospitalityOrder.findMany({ where: { tableId: table, status: { in: ["open", "billed"] } }, select: { id: true } });
            expect(live.map((o) => o.id)).toEqual([opened[0]]);
            // Both can add to it.
            await Promise.all(ids.map(() => L.orders.addLines(L.orderSchemas.addLinesInput.parse({ orderId: opened[0], lines: [{ id: randomUUID(), productId: menu.flan, quantity: 1 }] }), user)));
            expect(await L.prisma.hospitalityOrderLine.count({ where: { orderId: opened[0] } })).toBe(2);
        });

        it("closes a check once when two tills take the whole of it together", async () => {
            const orderId = (await L.prisma.hospitalityOrder.findFirstOrThrow({ where: { tableId: venue.tables[3], status: "open" } })).id;
            const both = await Promise.allSettled([randomUUID(), randomUUID()].map((id) => L.till.pay(L.tillSchemas.payInput.parse({ orderId, payments: [{ id, method: "card", amount: 1000 }] }), user)));
            expect(both.filter((r) => r.status === "fulfilled")).toHaveLength(1);
            // The second waits on the check's lock and finds it closed.
            expect(both.find((r) => r.status === "rejected")).toMatchObject({ reason: { key: "orders.closed" } });
            const order = await L.prisma.hospitalityOrder.findUniqueOrThrow({ where: { id: orderId }, include: { payments: true } });
            expect(order.status).toBe("paid");
            expect(order.payments).toHaveLength(1);
        });

        it("issues one invoice when the till and the guest's phone ask together", async () => {
            const orderId = (await L.prisma.hospitalityOrder.findFirstOrThrow({ where: { tableId: venue.tables[3], status: "paid" }, orderBy: { closedAt: "desc" } })).id;
            const customer = L.invoiceSchemas.customerInput.parse({ name: "Acme SL", taxId: "A58818501", address: "Gran Vía 2", postcode: "28013", city: "Madrid" });
            const both = await twice(() => L.invoices.issueInvoice(orderId, customer, { kind: "staff", actor: user }));
            expect(both.every((r) => r.status === "fulfilled")).toBe(true);
            expect(await L.prisma.hospitalityInvoice.count({ where: { orderId } })).toBe(1);
        });

        it("numbers a second venue's first takeaways and tickets apart, even taken at once", async () => {
            const other = await L.catalog.saveVenue(L.schemas.venueInput.parse({ id: null, name: `Bar ${run} Dos`, country: "ES" }), user);
            await L.till.startShift(other, 0, user);
            const ids = [randomUUID(), randomUUID()];
            await Promise.all(ids.map((id) => L.orders.openOrder(L.orderSchemas.openOrderInput.parse({ id, venueId: other, tableId: null, takeaway: true }), user)));
            const opened = await L.prisma.hospitalityOrder.findMany({ where: { id: { in: ids } } });
            expect(opened.map((o) => o.pickupNo).sort()).toEqual([1, 2]);
            for (const id of ids) await L.orders.addLines(L.orderSchemas.addLinesInput.parse({ orderId: id, lines: [{ id: randomUUID(), productId: menu.flan, quantity: 1 }] }), user);
            const paid = await Promise.all(ids.map((orderId) => L.till.pay(L.tillSchemas.payInput.parse({ orderId, payments: [{ id: randomUUID(), method: "card", amount: 500 }] }), user)));
            const year = new Date().getFullYear();
            // The same numbers as the first venue's own first tickets: each venue has its series.
            expect(paid.map((p) => p.ticketNo).sort()).toEqual([`T${year}-000001`, `T${year}-000002`]);
            const x = await L.till.xReport(other);
            await L.till.closeShift(other, x!.report.expected, user);
        });

        it("closes one Z when two tills close it together", async () => {
            const x = await L.till.xReport(venue.id);
            const both = await twice(() => L.till.closeShift(venue.id, x!.report.expected, user));
            expect(both.filter((r) => r.status === "fulfilled")).toHaveLength(1);
            expect(both.find((r) => r.status === "rejected")).toMatchObject({ reason: { key: "till.noShift" } });
        });
    });
});
