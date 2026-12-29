/**
 * The papers a check prints on the venue's printers: the receipt once per
 * check, the bill once per state of the check, each station's order on that
 * station's printer once per firing, and a test page whenever asked.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const VENUE = "0196f1d2-0000-7000-8000-0000000000a1";
const O1 = "0196f1d2-0000-7000-8000-0000000000c1";
const TILL = "0196f1d2-0000-7000-8000-0000000000b1";
const KITCHEN = "0196f1d2-0000-7000-8000-0000000000b2";

type PrintAnswer = { ok: true; jobId: string; created: boolean } | { ok: false; reason: "missing" | "busy" };

const db = vi.hoisted(() => ({
    order: null as null | Record<string, unknown>,
    printers: null as unknown,
    printTicket: vi.fn(async (..._args: unknown[]): Promise<PrintAnswer> => ({ ok: true, jobId: "j", created: true })),
    list: vi.fn(async () => [
        { id: "0196f1d2-0000-7000-8000-0000000000b1", name: "Till", address: "192.168.1.50", port: 9100, paper: "80", role: "receipt", problem: null as string | null },
        { id: "0196f1d2-0000-7000-8000-0000000000b2", name: "Kitchen", address: "192.168.1.60", port: 9100, paper: "80", role: "kitchen", problem: null as string | null }
    ]),
    updated: [] as unknown[],
    routes: new Map<string, string>(),
    steps: { prepStep: true, prepMode: "screen" } as Record<string, unknown>,
    stations: [] as Array<Record<string, unknown>>
}));

vi.mock("@polaris/db", () => {
    const venue = {
        findUniqueOrThrow: vi.fn(async () => ({ name: "Bar", businessName: "", taxId: "", address: "", currency: "EUR", footer: "", printers: db.printers })),
        findMany: vi.fn(async () => []),
        update: vi.fn(async (args: unknown) => db.updated.push(args)),
        findUnique: vi.fn(async () => db.steps)
    };
    return {
        prisma: {
            hospitalityStation: { findMany: vi.fn(async () => db.stations) },
            hospitalityOrder: { findUnique: vi.fn(async () => db.order) },
            hospitalityPrintRoute: {
                createMany: vi.fn(async ({ data }: { data: Array<{ jobKey: string; printerId: string }> }) => {
                    const [row] = data;
                    if (!row || db.routes.has(row.jobKey)) return { count: 0 };
                    db.routes.set(row.jobKey, row.printerId);
                    return { count: 1 };
                }),
                findUnique: vi.fn(async ({ where }: { where: { jobKey: string } }) => {
                    const printerId = db.routes.get(where.jobKey);
                    return printerId ? { printerId } : null;
                }),
                updateMany: vi.fn(async ({ where, data }: { where: { jobKey: string; printerId: string }; data: { printerId: string } }) => {
                    if (db.routes.get(where.jobKey) !== where.printerId) return { count: 0 };
                    db.routes.set(where.jobKey, data.printerId);
                    return { count: 1 };
                }),
                deleteMany: vi.fn(async ({ where }: { where: { jobKey?: string; printerId?: string } }) => {
                    if (!where.jobKey || db.routes.get(where.jobKey) !== where.printerId) return { count: 0 };
                    db.routes.delete(where.jobKey);
                    return { count: 1 };
                })
            },
            hospitalityTable: { findUnique: vi.fn(async () => ({ name: "Table 4" })) },
            hospitalityCategory: { findMany: vi.fn(async () => []) },
            hospitalityProduct: { findMany: vi.fn(async () => []) },
            hospitalityVenue: venue,
            $transaction: vi.fn(async (run: (tx: unknown) => unknown) => run({ hospitalityVenue: venue }))
        }
    };
});
vi.mock("@polaris/app-host", () => ({
    host: {
        receiptPrinters: { printTicket: db.printTicket, listPrinters: db.list },
        i18nRequest: { getLocale: vi.fn(async () => "en-US"), getClient: vi.fn(async () => undefined) }
    }
}));

const printing = await import("@polaris-app/hospitality/src/lib/printing");

const waiter = { id: "u1", name: "Ana" };

function line(id: string, station: string, status = "sent") {
    return { id, name: `Dish ${id}`, quantity: 1, unitPrice: 1000, taxRateBp: 1000, modifiers: null, discount: null, note: "", course: 0, station, status };
}

function orderRow(over: Record<string, unknown> = {}): Record<string, unknown> {
    return {
        venueId: VENUE, tableId: "t1", label: "", status: "paid", ticketNo: "T2026-000001", covers: 2, waiterName: "Ana", note: "", discount: null, taxIncluded: true, version: 7, closedAt: new Date("2026-11-28T21:00:00Z"),
        lines: [line("l1", "kitchen"), line("l2", "bar"), line("l3", "kitchen")],
        payments: [{ method: "cash", amount: 3000, rounding: 0, tip: 0, tendered: 5000 }],
        ...over
    };
}

const calls = () => db.printTicket.mock.calls.map((c) => ({ printer: c[0] as string, doc: c[1] as { kind: string; openDrawer?: boolean; lines: { name: string }[] }, key: c[3] as string }));

beforeEach(() => {
    db.order = orderRow();
    db.printers = { till: TILL, stations: { kitchen: KITCHEN } };
    db.updated = [];
    db.routes.clear();
    db.steps = { prepStep: true, prepMode: "screen" };
    db.stations = [];
    db.printTicket.mockReset();
    db.printTicket.mockImplementation(async () => ({ ok: true, jobId: "j", created: true }));
    db.list.mockImplementation(async () => printersWith({}));
});

const BAR = "0196f1d2-0000-7000-8000-0000000000b3";

function printersWith(problems: Record<string, string | null>) {
    return [
        { id: TILL, name: "Till", address: "192.168.1.50", port: 9100, paper: "80", role: "receipt", problem: problems[TILL] ?? null },
        { id: KITCHEN, name: "Kitchen", address: "192.168.1.60", port: 9100, paper: "80", role: "kitchen", problem: problems[KITCHEN] ?? null },
        { id: BAR, name: "Bar", address: "192.168.1.70", port: 9100, paper: "80", role: "receipt", problem: problems[BAR] ?? null }
    ];
}

describe("backup printer", () => {
    it("prints on the usual printer while it answers, even with a backup chosen", async () => {
        db.printers = { till: TILL, backup: { [TILL]: BAR } };
        db.list.mockImplementation(async () => printersWith({}));
        await expect(printing.printReceipt(O1, waiter, false)).resolves.toBe("printed");
        expect(calls().map((c) => c.printer)).toEqual([TILL]);
    });

    it("sends the paper to the backup when the usual printer reports a problem, but not for low paper", async () => {
        db.printers = { till: TILL, backup: { [TILL]: BAR } };
        db.list.mockImplementation(async () => printersWith({ [TILL]: "paper-out" }));
        await expect(printing.printReceipt(O1, waiter, false)).resolves.toBe("backup");
        expect(calls()[0]).toMatchObject({ printer: BAR, key: `receipt:${O1}` });
        db.routes.clear();
        db.printTicket.mockClear();
        db.list.mockImplementation(async () => printersWith({ [TILL]: "paper-low" }));
        await expect(printing.printReceipt(O1, waiter, false)).resolves.toBe("printed");
        expect(calls()[0]?.printer).toBe(TILL);
    });

    it("keeps a retry on the printer that took it, so the usual one never prints a second copy", async () => {
        db.printers = { till: TILL, backup: { [TILL]: BAR } };
        db.list.mockImplementation(async () => printersWith({ [TILL]: "unreachable" }));
        await printing.printReceipt(O1, waiter, false);
        db.list.mockImplementation(async () => printersWith({}));
        await expect(printing.printReceipt(O1, waiter, false)).resolves.toBe("backup");
        expect(calls().map((c) => c.printer)).toEqual([BAR, BAR]);
    });

    it("tries the backup when the usual printer refuses the job, and says why when both do", async () => {
        db.printers = { till: TILL, backup: { [TILL]: BAR } };
        db.list.mockImplementation(async () => printersWith({}));
        db.printTicket.mockImplementationOnce(async () => ({ ok: false, reason: "busy" }));
        await expect(printing.printBill(O1, waiter, false).catch((e: Error) => e.message)).resolves.toBe("orders.closed");
        db.order = orderRow({ status: "open" });
        await expect(printing.printBill(O1, waiter, false)).resolves.toBe("backup");
        expect(calls().map((c) => c.printer)).toEqual([TILL, BAR]);
        db.printTicket.mockClear();
        db.printTicket.mockImplementation(async () => ({ ok: false, reason: "busy" }));
        await expect(printing.printBill(O1, waiter, true)).resolves.toBe("busy");
        expect(db.routes.size).toBe(1);
    });

    it("does not use a backup that is itself down, and ignores one pointing at itself", async () => {
        db.printers = { till: TILL, backup: { [TILL]: BAR } };
        db.list.mockImplementation(async () => printersWith({ [TILL]: "offline", [BAR]: "cover-open" }));
        await expect(printing.printReceipt(O1, waiter, false)).resolves.toBe("printed");
        expect(calls()[0]?.printer).toBe(TILL);
        db.routes.clear();
        db.printTicket.mockClear();
        db.printers = { till: TILL, backup: { [TILL]: TILL } };
        await expect(printing.printReceipt(O1, waiter, false)).resolves.toBe("printed");
        expect(calls()[0]?.printer).toBe(TILL);
    });

    it("moves a station's order to its backup and reports it per station", async () => {
        db.printers = { till: TILL, stations: { kitchen: KITCHEN, bar: BAR }, backup: { [KITCHEN]: BAR } };
        db.list.mockImplementation(async () => printersWith({ [KITCHEN]: "unreachable" }));
        await expect(printing.printKitchen(O1, ["l1", "l2", "l3"], waiter)).resolves.toEqual({ kitchen: "backup", bar: "printed" });
        expect(calls().map((c) => c.printer)).toEqual([BAR, BAR]);
    });

    it("never sends a test page to the backup", async () => {
        db.printers = { till: TILL, backup: { [TILL]: BAR } };
        db.list.mockImplementation(async () => printersWith({ [TILL]: "unreachable" }));
        await printing.printTestPage(TILL);
        expect(calls().map((c) => c.printer)).toEqual([TILL]);
    });

    it("saves a backup, refuses a printer as its own, and lists only pairs still there", async () => {
        db.list.mockImplementation(async () => printersWith({}));
        await printing.setBackupPrinter(VENUE, TILL, BAR);
        expect(db.updated.at(-1)).toMatchObject({ data: { printers: { till: TILL, backup: { [TILL]: BAR } } } });
        await expect(printing.setBackupPrinter(VENUE, TILL, TILL)).rejects.toThrow("print.backupSelf");
        db.printers = { till: TILL, backup: { [TILL]: BAR, [KITCHEN]: "0196f1d2-0000-7000-8000-0000000000ff" } };
        db.list.mockImplementation(async () => printersWith({}));
        const venue = await printing.readVenuePrinting(VENUE);
        expect(venue.backup).toEqual({ [TILL]: BAR });
    });
});

describe("printReceipt", () => {
    it("prints once per check on the till printer and opens the drawer for cash", async () => {
        await expect(printing.printReceipt(O1, waiter, false)).resolves.toBe("printed");
        const [first] = calls();
        expect(first).toMatchObject({ printer: TILL, key: `receipt:${O1}`, doc: { kind: "receipt", openDrawer: true } });
    });

    it("prints a copy on request that never opens the drawer", async () => {
        await printing.printReceipt(O1, waiter, true);
        const [copy] = calls();
        expect(copy?.key.startsWith(`receipt:${O1}:`)).toBe(true);
        expect(copy?.doc.openDrawer).toBe(false);
    });

    it("refuses a check that is not paid, and another venue's device", async () => {
        db.order = orderRow({ status: "open" });
        await expect(printing.printReceipt(O1, waiter, false)).rejects.toMatchObject({ key: "print.notPaid" });
        db.order = orderRow();
        const device = { id: "d1", name: "Tablet", device: true, venueId: "0196f1d2-0000-7000-8000-0000000000a2" };
        await expect(printing.printReceipt(O1, device, false)).rejects.toMatchObject({ key: "orders.gone" });
    });

    it("says so when the till has no printer", async () => {
        db.printers = { stations: { kitchen: KITCHEN } };
        await expect(printing.printReceipt(O1, waiter, false)).resolves.toBe("noPrinter");
        expect(db.printTicket).not.toHaveBeenCalled();
    });
});

describe("printBill", () => {
    it("keys the bill by the check's version, so the same bill prints once", async () => {
        db.order = orderRow({ status: "billed", payments: [] });
        await printing.printBill(O1, waiter, false);
        expect(calls()[0]).toMatchObject({ printer: TILL, key: `bill:${O1}:7`, doc: { kind: "bill" } });
    });

    it("refuses a paid check", async () => {
        await expect(printing.printBill(O1, waiter, false)).rejects.toMatchObject({ key: "orders.closed" });
    });
});

describe("printKitchen", () => {
    it("sends each dish of a set menu to its own station, saying which set menu it is part of, and bills the set menu as one line", async () => {
        const set = { ...line("s1", "kitchen", "set"), name: "Menú del día", unitPrice: 1450, modifiers: [{ name: "Salmorejo", price: 0 }, { name: "Copa de vino", price: 0 }], setOf: null, setName: "" };
        const dish = (id: string, name: string, station: string, course: number) => ({ ...line(id, station), name, unitPrice: 0, course, setOf: "s1", setName: "Menú del día" });
        db.order = orderRow({ status: "open", lines: [set, dish("d1", "Salmorejo", "kitchen", 1), dish("d2", "Copa de vino", "bar", 0)] });
        db.printers = { till: TILL, stations: { kitchen: KITCHEN, bar: BAR } };
        db.list.mockImplementation(async () => printersWith({}));
        await expect(printing.printKitchen(O1, ["d1", "d2"], waiter)).resolves.toEqual({ kitchen: "printed", bar: "printed" });
        const docs = calls().map((c) => ({ printer: c.printer, doc: c.doc as unknown as { lines: Array<{ name: string; modifiers?: Array<{ label: string }> }> } }));
        expect(docs.map((d) => [d.printer, d.doc.lines.map((l) => l.name)])).toEqual([[KITCHEN, ["Salmorejo"]], [BAR, ["Copa de vino"]]]);
        expect(docs[0]?.doc.lines[0]?.modifiers?.[0]?.label).toMatch(/Menú del día/);
        db.printTicket.mockClear();
        await printing.printBill(O1, waiter, false);
        expect(calls()[0]?.doc.lines.map((l) => l.name)).toEqual(["Menú del día"]);
    });

    it("prints the fired lines on their station's printer, and nothing for a station without one", async () => {
        db.order = orderRow({ status: "open" });
        await expect(printing.printKitchen(O1, ["l1", "l2"], waiter)).resolves.toEqual({ kitchen: "printed" });
        const [only, ...rest] = calls();
        expect(rest).toEqual([]);
        expect(only?.printer).toBe(KITCHEN);
        expect(only?.doc.kind).toBe("kitchen");
        expect(only?.doc.lines.map((l) => l.name)).toEqual(["Dish l1"]);
    });

    it("gives the same firing the same key whatever order the lines come in", async () => {
        db.order = orderRow({ status: "open" });
        await printing.printKitchen(O1, ["l1", "l3"], waiter);
        await printing.printKitchen(O1, ["l3", "l1"], waiter);
        const [a, b] = calls();
        expect(a?.key).toBe(b?.key);
        expect(a?.key.startsWith("kitchen:kitchen:")).toBe(true);
    });

    it("prints a fresh copy on \"Print again\", only at the stations asked for", async () => {
        db.order = orderRow({ status: "open" });
        db.printers = { till: TILL, stations: { kitchen: KITCHEN, bar: TILL } };
        await printing.printKitchen(O1, ["l1", "l2"], waiter);
        await expect(printing.printKitchen(O1, ["l1", "l2"], waiter, true, ["bar"])).resolves.toEqual({ bar: "printed" });
        await printing.printKitchen(O1, ["l1", "l2"], waiter, true, ["bar"]);
        const [kitchen, bar, again, twice] = calls();
        expect(kitchen?.printer).toBe(KITCHEN);
        expect(again?.printer).toBe(TILL);
        expect(again?.doc.lines.map((l) => l.name)).toEqual(["Dish l2"]);
        expect(again?.key.startsWith(`${bar?.key}:`)).toBe(true);
        expect(twice?.key).not.toBe(again?.key);
    });

    it("says which station did not print and why", async () => {
        db.order = orderRow({ status: "open" });
        db.printTicket.mockResolvedValueOnce({ ok: false, reason: "busy" });
        await expect(printing.printKitchen(O1, ["l1"], waiter)).resolves.toEqual({ kitchen: "busy" });
    });

    it("prints nothing when no station has a printer or nothing was fired", async () => {
        db.printers = { till: TILL };
        await expect(printing.printKitchen(O1, ["l1"], waiter)).resolves.toEqual({});
        await expect(printing.printKitchen(O1, [], waiter)).resolves.toEqual({});
        expect(db.printTicket).not.toHaveBeenCalled();
    });
});

describe("printKitchen at a station that only prints", () => {
    const own = (key: string, kind: string, prepMode = "") => ({ id: `id-${key}`, key, name: "", kind, roomIds: [], position: 0, prepMode });

    it("prints a print-only venue's order on the station printer exactly as a screen venue's", async () => {
        db.order = orderRow({ status: "open" });
        db.steps = { prepStep: true, prepMode: "print" };
        await expect(printing.printKitchen(O1, ["l1"], waiter)).resolves.toEqual({ kitchen: "printed" });
        expect(calls()[0]?.printer).toBe(KITCHEN);
        expect(calls()[0]?.key.startsWith("kitchen:kitchen:")).toBe(true);
    });

    it("says a print-only station with no printer never got the order, instead of dropping it", async () => {
        db.order = orderRow({ status: "open" });
        db.steps = { prepStep: true, prepMode: "print" };
        // The kitchen prints; the bar only prints and has no printer chosen.
        await expect(printing.printKitchen(O1, ["l1", "l2"], waiter)).resolves.toEqual({ kitchen: "printed", bar: "unset" });
        db.printers = { till: TILL };
        await expect(printing.printKitchen(O1, ["l1", "l2"], waiter)).resolves.toEqual({ kitchen: "unset", bar: "unset" });
    });

    it("keeps a screen station with no printer quiet: its screen has the order", async () => {
        db.order = orderRow({ status: "open" });
        db.stations = [own("kitchen", "kitchen"), own("bar", "bar", "print")];
        db.printers = { till: TILL };
        // Only the bar prints only, so only the bar is said.
        await expect(printing.printKitchen(O1, ["l1", "l2"], waiter)).resolves.toEqual({ bar: "unset" });
        expect(db.printTicket).not.toHaveBeenCalled();
    });

    it("answers a refused job at a print-only station as any other, so Print again is offered", async () => {
        db.order = orderRow({ status: "open" });
        db.steps = { prepStep: true, prepMode: "print" };
        db.printTicket.mockResolvedValueOnce({ ok: false, reason: "missing" });
        await expect(printing.printKitchen(O1, ["l1"], waiter)).resolves.toEqual({ kitchen: "noPrinter" });
    });

    it("prints nothing for a venue with no kitchen", async () => {
        db.order = orderRow({ status: "open", lines: [line("l1", ""), line("l2", "")] });
        db.steps = { prepStep: false, prepMode: "none" };
        await expect(printing.printKitchen(O1, ["l1", "l2"], waiter)).resolves.toEqual({});
        expect(db.printTicket).not.toHaveBeenCalled();
    });
});

describe("stations and the test page", () => {
    it("names kitchen and bar first, then every other station in use once", () => {
        expect(printing.stationNames([])).toEqual(["kitchen", "bar"]);
        expect(printing.stationNames(["Terraza", "bar", null, " ", "Grill", "Terraza", "kitchen"])).toEqual(["kitchen", "bar", "Grill", "Terraza"]);
    });

    it("chooses a station's printer and keeps the till's", async () => {
        await printing.setStationPrinter(VENUE, "bar", TILL);
        expect(db.updated[0]).toMatchObject({ data: { printers: { till: TILL, stations: { kitchen: KITCHEN, bar: TILL } } } });
        await printing.setStationPrinter(VENUE, "kitchen", null);
        expect((db.updated[1] as { data: { printers: { stations: Record<string, string> } } }).data.printers.stations).toEqual({});
        await expect(printing.setStationPrinter(VENUE, "bar", "0196f1d2-0000-7000-8000-0000000000b9")).rejects.toMatchObject({ key: "print.printerGone" });
    });

    it("prints a fresh test page every time", async () => {
        await printing.printTestPage(KITCHEN);
        await printing.printTestPage(KITCHEN);
        const [a, b] = calls();
        expect(a?.printer).toBe(KITCHEN);
        expect(a?.key).not.toBe(b?.key);
        await expect(printing.printTestPage("0196f1d2-0000-7000-8000-0000000000b9")).rejects.toMatchObject({ key: "print.printerGone" });
    });
});
