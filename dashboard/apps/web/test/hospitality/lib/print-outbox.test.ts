/**
 * Kitchen paper is written down with the step that owes it and printed from
 * there: once after a server that died in between, again while a printer
 * cannot take it, shown when it is given up on, and a moved check tells the
 * stations that already have its ticket.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const VENUE = "0196f1d2-0000-7000-8000-0000000000a1";
const ORDER = "0196f1d2-0000-7000-8000-0000000000c1";
const KITCHEN = "0196f1d2-0000-7000-8000-0000000000b2";
const SOUP = "0196f1d2-0000-7000-8000-0000000000d1";

const db = vi.hoisted(() => ({
    current: null as null | ReturnType<typeof import("../helpers/service-db").serviceDb>
}));
const queue = vi.hoisted(() => ({
    /** The printer layer's jobs by printer and key: the same pair prints once. */
    jobs: new Map<string, { id: string; state: string; title: string; text: string }>(),
    refuse: false,
    n: 0
}));

vi.mock("@polaris/db", async () => {
    const { serviceDb } = await import("../helpers/service-db");
    db.current = serviceDb();
    return {
        Prisma: { DbNull: null, AnyNull: null, PrismaClientKnownRequestError: class extends Error {} },
        prisma: db.current.prisma
    };
});
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock("@polaris/app-host", () => ({
    host: {
        i18nRequest: { getLocale: async () => "en-US", getClient: async () => undefined },
        receiptPrinters: {
            listPrinters: async () => [{ id: KITCHEN, name: "Kitchen", paper: "80", problem: null }],
            printTicket: async (printer: string, document: unknown, _labels: unknown, key: string) => {
                if (queue.refuse) return { ok: false, reason: "busy" };
                const found = queue.jobs.get(`${printer}|${key}`);
                if (found) return { ok: true, jobId: found.id, created: false };
                const id = `host-${++queue.n}`;
                queue.jobs.set(`${printer}|${key}`, { id, state: "queued", title: "", text: JSON.stringify(document) });
                return { ok: true, jobId: id, created: true };
            },
            jobStates: async (ids: string[]) =>
                [...queue.jobs.values()].filter((j) => ids.includes(j.id)).map((j) => ({ id: j.id, state: j.state, problem: j.state === "failed" ? "offline" : null }))
        }
    }
}));
vi.mock("@polaris-app/hospitality/src/lib/live", () => ({ publishHospitalityChange: vi.fn() }));
vi.mock("@polaris-app/hospitality/src/lib/events", () => ({ orderSent: vi.fn() }));
vi.mock("@polaris-app/hospitality/src/lib/stock", () => ({ takeStock: vi.fn(async () => undefined) }));

const orders = await import("@polaris-app/hospitality/src/lib/orders");
const outbox = await import("@polaris-app/hospitality/src/lib/print-outbox");

const actor = { id: "u", name: "Ana" };
const rows = (model: string) => db.current!.rows(model);
const add = (model: string, row: Record<string, unknown>) => rows(model).push(row);
const job = () => rows("hospitalityPrintJob")[0]!;
const papers = () => [...queue.jobs.values()];
const later = (ms: number) => Date.now() + ms;

beforeEach(() => {
    db.current!.reset();
    queue.jobs.clear();
    queue.refuse = false;
    add("hospitalityVenue", { id: VENUE, name: "Bar", currency: "EUR", country: "ES", printers: { stations: { kitchen: KITCHEN } }, prepStep: true, prepMode: "screen", tipsEnabled: false, tipPercents: [] });
    add("hospitalityTable", { id: "t1", name: "Three", room: { areaId: null } });
    add("hospitalityTable", { id: "t2", name: "Five", room: { areaId: null } });
    add("hospitalityOrder", { id: ORDER, venueId: VENUE, tableId: "t1", label: "", pickupNo: null, status: "open", version: 1, taxIncluded: true, serviceBp: 0, discount: null, channel: "", promoCode: "", promoIds: [], voucherId: null, covers: 2, allergies: [], note: "", waiterName: "Ana", ticketNo: null });
    add("hospitalityOrderLine", {
        id: SOUP, orderId: ORDER, productId: null, name: "Soup", unitPrice: 500, quantity: 1, taxRateBp: 1000, modifiers: [], note: "", course: 0, seat: 0,
        station: "kitchen", status: "pending", sentAt: null, discount: null, byName: "Ana", setOf: null, setName: "", remakeOf: null, surcharge: 0, promoOff: 0, promoName: "",
        held: false, round: 0, createdAt: new Date()
    });
});

const send = () => orders.fireLines(ORDER, null, actor);

describe("a sent round's tickets", () => {
    it("are written with the send and printed once after a crash before printing", async () => {
        await send();
        expect(job()).toMatchObject({ state: "pending", lineIds: [SOUP] });
        expect(papers()).toHaveLength(0);
        // The request died here. Too early for the sweep: the request would still be printing.
        await outbox.sweepPrintOutbox();
        expect(papers()).toHaveLength(0);
        await outbox.sweepPrintOutbox(later(31_000));
        await outbox.sweepPrintOutbox(later(120_000));
        expect(papers()).toHaveLength(1);
        expect(job().state).toBe("queued");
        papers()[0]!.state = "printed";
        await outbox.sweepPrintOutbox(later(180_000));
        expect(job().state).toBe("done");
    });

    it("do not print twice when the process died after the printer took them", async () => {
        await send();
        await outbox.printNow(ORDER);
        // As a crash would leave it: claimed, never marked.
        Object.assign(job(), { state: "printing", nextAt: new Date() });
        await outbox.sweepPrintOutbox(later(61_000));
        expect(papers()).toHaveLength(1);
    });

    it("are tried again, then left failed, and a retry prints them", async () => {
        queue.refuse = true;
        await send();
        expect(await outbox.printNow(ORDER)).toEqual({ kitchen: "busy" });
        expect(job()).toMatchObject({ state: "pending", problem: "busy", stations: ["kitchen"] });
        for (let i = 1; i <= outbox.MAX_ATTEMPTS; i++) await outbox.sweepPrintOutbox(later(i * 400_000));
        expect(job()).toMatchObject({ state: "failed", attempts: outbox.MAX_ATTEMPTS });
        const [shown] = await outbox.readPrintJobs(VENUE);
        expect(shown).toMatchObject({ state: "failed", place: "Three", stations: ["kitchen"] });
        queue.refuse = false;
        expect(await outbox.retryPrintJob(VENUE, job().id)).toEqual({ kitchen: "printed" });
        expect(papers()).toHaveLength(1);
        expect(papers()[0]!.text).not.toContain("REPRINT");
    });

    it("mark a new copy as a reprint when the first may be on paper", async () => {
        await send();
        await outbox.printNow(ORDER);
        papers()[0]!.state = "uncertain";
        await outbox.sweepPrintOutbox(later(1_000));
        expect(job()).toMatchObject({ state: "failed", problem: "uncertain" });
        await outbox.retryPrintJob(VENUE, job().id);
        expect(papers()).toHaveLength(2);
        expect(papers()[1]!.text).toContain("REPRINT");
    });

    it("tell the kitchen when the table moves after its ticket", async () => {
        await send();
        await outbox.printNow(ORDER);
        await orders.moveOrder(ORDER, "t2", actor);
        await outbox.printNow(ORDER);
        expect(papers()).toHaveLength(2);
        expect(papers()[1]!.text).toContain("Three -> Five");
        expect(papers()[1]!.text).toContain("Soup");
    });

    it("print the VOID of a removed line once after a crash before printing", async () => {
        await send();
        await outbox.printNow(ORDER);
        await orders.removeLine(SOUP, actor, undefined, "Wrong table", async () => ({ id: "m", name: "Marta", via: "account" }) as never);
        // The request died here: the removal is stored, and so is its paper.
        expect(rows("hospitalityPrintJob")[1]).toMatchObject({ kind: "void", state: "pending", lineIds: [SOUP] });
        expect(papers()).toHaveLength(1);
        await outbox.sweepPrintOutbox(later(31_000));
        await outbox.sweepPrintOutbox(later(120_000));
        expect(papers()).toHaveLength(2);
        expect(papers()[1]!.text).toContain("VOID");
        expect(papers()[1]!.text).toContain("Wrong table");
    });

    it("say nothing about a move of lines not sent yet", async () => {
        await orders.moveOrder(ORDER, "t2", actor);
        expect(rows("hospitalityPrintJob")).toHaveLength(0);
    });
});
