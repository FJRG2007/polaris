/**
 * Set menus ("menú del día"): what a set menu may offer, what a waiter's
 * choices must be, what the line costs with its supplements, where each dish
 * goes (its own station, the course the set menu gives it), that a sold-out
 * dish cannot be chosen, and how the bill and the kitchen paper print it.
 */

import { describe, expect, it } from "vitest";
import {
    checkSetDrafts,
    chooseSet,
    courseDone,
    dishesOffered,
    openCourse,
    parseSupplement,
    readSetMenu,
    setAllergens,
    setMenuSchema,
    setStatus,
    SET_STATUS,
    togglePick,
    toSetDrafts,
    toSetMenu,
    type SetDish,
    type SetMenu,
    type SetPick
} from "@polaris-app/hospitality/src/model/set-menus";
import { lineTotal, orderTotals } from "@polaris-app/hospitality/src/model/pricing";
import { billTicket, kitchenTicket, type PrintLine, type PrintOrder, type TicketWords } from "@polaris-app/hospitality/src/model/order-tickets";
import { allFiredReady } from "@polaris-app/hospitality/src/model/pickup";
import { lastRound } from "@polaris-app/hospitality/src/model/rounds";
import { firesNow, nextCourse } from "@polaris-app/hospitality/src/model/courses";
import { addLinesInput } from "@polaris-app/hospitality/src/model/order-schemas";

const uuid = (n: number) => `0196f1d2-0000-7000-8000-${String(n).padStart(12, "0")}`;
const SALAD = uuid(1);
const SOUP = uuid(2);
const STEAK = uuid(3);
const HAKE = uuid(4);
const FLAN = uuid(5);
const WINE = uuid(6);
const WATER = uuid(7);

const MENU: SetMenu = setMenuSchema.parse({
    courses: [
        { id: "first", name: "Primeros", course: 1, picks: 1, options: [{ productId: SALAD }, { productId: SOUP }] },
        { id: "second", name: "Segundos", course: 2, picks: 1, options: [{ productId: HAKE }, { productId: STEAK, supplement: 300 }] },
        { id: "dessert", name: "Postre", course: 3, picks: 1, options: [{ productId: FLAN }] },
        { id: "drink", name: "Bebida", course: 0, picks: 1, required: false, options: [{ productId: WINE }, { productId: WATER }] }
    ]
});

const DISHES: Record<string, SetDish> = {
    [SALAD]: { id: SALAD, name: "Ensalada mixta", available: true, station: "kitchen", modifiers: [] },
    [SOUP]: { id: SOUP, name: "Salmorejo", available: true, station: "kitchen", modifiers: [] },
    [HAKE]: { id: HAKE, name: "Merluza", available: true, station: "kitchen", modifiers: [] },
    [STEAK]: {
        id: STEAK,
        name: "Entrecot",
        available: true,
        station: "grill",
        modifiers: [{ id: "point", min: 1, max: 1, options: [{ id: "rare", name: "Poco hecho", price: 0 }, { id: "done", name: "Al punto", price: 0 }] }]
    },
    [FLAN]: { id: FLAN, name: "Flan", available: true, station: "kitchen", modifiers: [] },
    [WINE]: { id: WINE, name: "Copa de vino", available: true, station: "bar", modifiers: [] },
    [WATER]: { id: WATER, name: "Agua", available: true, station: "bar", modifiers: [] }
};
const dishOf = (id: string) => DISHES[id];
const pick = (n: number, courseId: string, productId: string, modifierIds: string[] = []): SetPick => ({ id: uuid(100 + n), courseId, productId, modifierIds });

const FULL = [pick(1, "first", SALAD), pick(2, "second", STEAK, ["done"]), pick(3, "dessert", FLAN), pick(4, "drink", WINE)];

describe("a set menu as it is saved", () => {
    it("reads a stored one, and an ordinary product reads as none", () => {
        expect(readSetMenu(MENU)).toEqual(MENU);
        expect(readSetMenu(null)).toBeNull();
        expect(readSetMenu({ courses: [] })).toBeNull();
        expect(readSetMenu("menu")).toBeNull();
    });

    it("refuses a course that asks for more dishes than it offers, or offers one twice", () => {
        const course = { id: "a", name: "Primeros", course: 1, picks: 2, options: [{ productId: SALAD }] };
        expect(setMenuSchema.safeParse({ courses: [course] }).success).toBe(false);
        expect(setMenuSchema.safeParse({ courses: [{ ...course, picks: 1, options: [{ productId: SALAD }, { productId: SALAD }] }] }).success).toBe(false);
        expect(setMenuSchema.safeParse({ courses: [{ ...course, picks: 1 }, { ...course, picks: 1 }] }).success).toBe(false);
    });

    it("offers only dishes of the menu, never another set menu nor itself", () => {
        const products = Object.keys(DISHES).map((id) => ({ id, setMenu: null }));
        expect(dishesOffered(MENU, products, uuid(99))).toBe(true);
        expect(dishesOffered(MENU, products.filter((p) => p.id !== FLAN), uuid(99))).toBe(false);
        expect(dishesOffered(MENU, products.map((p) => (p.id === FLAN ? { ...p, setMenu: MENU } : p)), uuid(99))).toBe(false);
        expect(dishesOffered(MENU, products, FLAN)).toBe(false);
    });
});

describe("choosing the dishes", () => {
    it("takes one dish per course, the dish's own required options chosen, and skips a course that may be skipped", () => {
        const choice = chooseSet(MENU, FULL, dishOf);
        expect(choice.ok).toBe(true);
        const noDrink = chooseSet(MENU, FULL.slice(0, 3), dishOf);
        expect(noDrink.ok).toBe(true);
    });

    it("refuses a missing course, a second dish where one is taken, a dish the course does not offer, and a missing option", () => {
        expect(chooseSet(MENU, FULL.slice(1), dishOf)).toMatchObject({ ok: false, problem: "count", courseId: "first" });
        expect(chooseSet(MENU, [...FULL, pick(5, "first", SOUP)], dishOf)).toMatchObject({ ok: false, problem: "count", courseId: "first" });
        expect(chooseSet(MENU, [pick(1, "first", FLAN), ...FULL.slice(1)], dishOf)).toMatchObject({ ok: false, problem: "dish" });
        expect(chooseSet(MENU, [FULL[0]!, pick(2, "second", STEAK), ...FULL.slice(2)], dishOf)).toMatchObject({ ok: false, problem: "options", name: "Entrecot" });
        expect(chooseSet(MENU, [...FULL, pick(9, "lunch", SALAD)], dishOf)).toMatchObject({ ok: false, problem: "course" });
        expect(chooseSet(MENU, [FULL[0]!, FULL[0]!, ...FULL.slice(1)], dishOf)).toMatchObject({ ok: false, problem: "dish" });
    });

    it("refuses a dish sold out (86) by name, and lets the other dish of the course through", () => {
        const out = (id: string) => (id === STEAK ? { ...DISHES[STEAK]!, available: false } : DISHES[id]);
        expect(chooseSet(MENU, FULL, out)).toMatchObject({ ok: false, problem: "soldOut", courseId: "second", name: "Entrecot" });
        expect(chooseSet(MENU, [FULL[0]!, pick(2, "second", HAKE), ...FULL.slice(2)], out).ok).toBe(true);
    });

    it("a tap swaps the dish of a course that takes one, and ignores a dish the course does not offer", () => {
        let id = 0;
        const make = () => uuid(500 + ++id);
        let picks = togglePick(MENU, [], "first", SALAD, make);
        picks = togglePick(MENU, picks, "first", SOUP, make);
        expect(picks.map((p) => p.productId)).toEqual([SOUP]);
        expect(togglePick(MENU, picks, "first", FLAN, make)).toEqual(picks);
        expect(togglePick(MENU, picks, "first", SOUP, make)).toEqual([]);
    });

    it("steps to the first course still to choose, and calls a skippable course done with nothing", () => {
        expect(openCourse(MENU, [])).toBe(0);
        expect(openCourse(MENU, FULL.slice(0, 1))).toBe(1);
        expect(openCourse(MENU, FULL.slice(0, 3))).toBeNull();
        expect(courseDone(MENU.courses[3]!, [])).toBe(true);
    });
});

describe("the price of a set menu", () => {
    it("is the set price plus the supplements of the dishes chosen, sold as one line", () => {
        const choice = chooseSet(MENU, FULL, dishOf);
        if (!choice.ok) throw new Error("expected a choice");
        expect(choice.supplements).toEqual([
            { name: "Ensalada mixta", price: 0 },
            { name: "Entrecot", price: 300 },
            { name: "Flan", price: 0 },
            { name: "Copa de vino", price: 0 }
        ]);
        const line = { unitPrice: 1450, quantity: 2, taxRateBp: 1000, modifiers: choice.supplements, discount: null };
        expect(lineTotal(line)).toBe(2 * (1450 + 300));
        // The dishes' own lines carry no money: the check is the set menu's line alone.
        const dishes = choice.dishes.map((d) => ({ unitPrice: 0, quantity: 2, taxRateBp: 1000, modifiers: d.modifiers, discount: null }));
        const totals = orderTotals([line, ...dishes], null, true);
        expect(totals.total).toBe(3500);
        expect(totals.taxes).toEqual([{ rateBp: 1000, base: 3182, amount: 318 }]);
    });

    it("reads a supplement as typed, and refuses one that cannot be a price", () => {
        expect(parseSupplement("")).toBe(0);
        expect(parseSupplement("3")).toBe(300);
        expect(parseSupplement("+2,50")).toBe(250);
        expect(parseSupplement("-1")).toBeNull();
        expect(parseSupplement("abc")).toBeNull();
    });
});

describe("the kitchen gets the real dishes", () => {
    it("each dish at its own station, in the course the set menu gives it, its options free", () => {
        const choice = chooseSet(MENU, FULL, dishOf);
        if (!choice.ok) throw new Error("expected a choice");
        expect(choice.dishes.map((d) => [d.name, d.station, d.course])).toEqual([
            ["Ensalada mixta", "kitchen", 1],
            ["Entrecot", "grill", 2],
            ["Flan", "kitchen", 3],
            ["Copa de vino", "bar", 0]
        ]);
        expect(choice.dishes.map((d) => d.id)).toEqual(FULL.map((p) => p.id));
        expect(choice.dishes[1]?.modifiers).toEqual([{ name: "Al punto", price: 0 }]);
    });

    it("fires like any course: the drink at once, the seconds held for marchar", () => {
        const lines = [
            { course: 0, status: SET_STATUS },
            { course: 1, status: "pending" },
            { course: 2, status: "pending" },
            { course: 3, status: "pending" },
            { course: 0, status: "pending" }
        ];
        expect(lines.map((l) => firesNow(l, lines, true))).toEqual([false, true, false, false, true]);
        expect(nextCourse(lines.map((l, i) => (i === 1 || i === 4 ? { ...l, status: "sent" } : l)))).toBe(2);
    });

    it("reads the set menu's state from its dishes, and a takeaway is called once its dishes are ready", () => {
        expect(setStatus(["sent", "pending"])).toBe("pending");
        expect(setStatus(["sent", "ready"])).toBe("sent");
        expect(setStatus(["ready", "served"])).toBe("ready");
        expect(setStatus(["served", "void"])).toBe("served");
        expect(setStatus(["void"])).toBe("void");
        expect(allFiredReady([SET_STATUS, "ready", "served"])).toBe(true);
        expect(allFiredReady([SET_STATUS, "sent"])).toBe(false);
    });

    it("never repeats a set menu or its dishes as another round", () => {
        const at = "2026-11-30T13:00:00.000Z";
        const fired = [
            { productId: uuid(90), quantity: 1, course: 0, note: "", status: SET_STATUS, sentAt: at, modifiers: [] },
            { productId: SALAD, quantity: 1, course: 1, note: "", status: "sent", sentAt: at, modifiers: [], setOf: uuid(91) },
            { productId: WATER, quantity: 1, course: 0, note: "", status: "sent", sentAt: at, modifiers: [] }
        ];
        expect(lastRound(fired).map((l) => l.productId)).toEqual([WATER]);
    });

    it("joins every chosen dish's allergens", () => {
        const contains: Record<string, string[]> = { [SALAD]: ["eggs"], [FLAN]: ["eggs", "milk"] };
        expect(setAllergens(FULL, (id) => contains[id] ?? []).sort()).toEqual(["eggs", "milk"]);
    });
});

const WORDS: TicketWords = {
    receiptTitle: "SIMPLIFIED INVOICE",
    billTitle: "BILL",
    ticket: "Ticket",
    date: "Date",
    table: "Table",
    covers: "Guests",
    waiter: "Served by",
    note: "Note",
    paidSoFar: "Paid so far",
    due: "Still to pay",
    discount: "Discount",
    rounding: "Rounding",
    tax: (rate) => `VAT ${rate}`,
    method: (m) => m,
    course: (c) => ["Now", "1st", "2nd", "Dessert"][c] ?? String(c),
    inSet: (name) => `Part of ${name}`
};

describe("the papers", () => {
    const set: PrintLine = {
        id: "s", name: "Menú del día", quantity: 1, unitPrice: 1450, taxRateBp: 1000, discount: null, note: "", course: 0, station: "kitchen", status: SET_STATUS,
        modifiers: [{ name: "Ensalada mixta", price: 0 }, { name: "Entrecot", price: 300 }]
    };
    const dish = (id: string, name: string, course: number, station: string): PrintLine => ({
        id, name, quantity: 1, unitPrice: 0, taxRateBp: 1000, discount: null, note: "", course, station, status: "sent", modifiers: [], setOf: "s", setName: "Menú del día"
    });
    const order: PrintOrder = {
        ticketNo: null, place: "Table 4", covers: 2, waiterName: "Ana", note: "", discount: null, taxIncluded: true,
        lines: [set, dish("d1", "Ensalada mixta", 1, "kitchen"), dish("d2", "Entrecot", 2, "grill")],
        payments: []
    };

    it("bills the set menu as one line with its dishes under it, never the dishes' own lines", () => {
        const doc = billTicket({ venue: { name: "Bar", businessName: "", taxId: "", address: "", currency: "EUR", footer: "" }, order, locale: "es-ES", at: new Date("2026-11-30T13:00:00Z"), words: WORDS });
        expect(doc.lines?.map((l) => l.name)).toEqual(["Menú del día"]);
        expect(doc.lines?.[0]?.modifiers).toEqual([{ label: "Ensalada mixta", amount: 0 }, { label: "Entrecot", amount: 300 }]);
        expect(doc.totals?.total).toBe(1750);
    });

    it("prints each dish on its station's order, saying which set menu it is part of", () => {
        const doc = kitchenTicket({ stationName: "Grill", order, lines: [order.lines[2]!], locale: "es-ES", at: new Date("2026-11-30T13:00:00Z"), words: WORDS });
        expect(doc.lines?.map((l) => [l.name, l.course])).toEqual([["Entrecot", "2nd"]]);
        expect(doc.lines?.[0]?.modifiers?.[0]).toEqual({ label: "Part of Menú del día", amount: 0 });
    });
});

describe("a round queued on a device", () => {
    it("carries the dishes chosen with ids made on the device, and a round queued before set menus still reads", () => {
        const order = uuid(80);
        const queued = { orderId: order, lines: [{ id: uuid(81), productId: uuid(82), quantity: 1, set: FULL }] };
        expect(addLinesInput.parse(queued).lines[0]?.set.map((p) => p.id)).toEqual(FULL.map((p) => p.id));
        const before = { orderId: order, lines: [{ id: uuid(81), productId: uuid(82), quantity: 1, modifierIds: [], note: "", course: 0 }] };
        expect(addLinesInput.parse(before).lines[0]?.set).toEqual([]);
        expect(addLinesInput.safeParse({ orderId: order, lines: [{ id: uuid(81), productId: uuid(82), quantity: 1, set: [{ ...FULL[0]!, id: "made-up" }] }] }).success).toBe(false);
    });
});

describe("the editor's courses", () => {
    it("saves what the manager typed, holding the picks to what each course offers", () => {
        const drafts = [{ id: "first", name: " Primeros ", course: 1, picks: 3, required: true, options: [{ productId: SALAD, supplement: "" }, { productId: SOUP, supplement: "1,50" }] }];
        expect(checkSetDrafts(drafts).ok).toBe(true);
        const saved = toSetMenu(drafts);
        expect(saved).toEqual({ courses: [{ id: "first", name: "Primeros", course: 1, picks: 2, required: true, options: [{ productId: SALAD, supplement: 0 }, { productId: SOUP, supplement: 150 }] }] });
        expect(setMenuSchema.safeParse(saved).success).toBe(true);
        expect(toSetDrafts(saved, (c) => (c / 100).toFixed(2).replace(".", ","))[0]?.options[1]?.supplement).toBe("1,50");
    });

    it("names what stops a save: a course with no name, no dishes, a supplement that cannot be read, no course at all", () => {
        expect(checkSetDrafts([])).toMatchObject({ ok: false });
        const check = checkSetDrafts([
            { id: "a", name: "", course: 1, picks: 1, required: true, options: [{ productId: SALAD, supplement: "" }] },
            { id: "b", name: "Postre", course: 3, picks: 1, required: true, options: [] },
            { id: "c", name: "Bebida", course: 0, picks: 1, required: false, options: [{ productId: WINE, supplement: "x" }] }
        ]);
        expect(check.ok).toBe(false);
        expect(check.courses.map((c) => c.course)).toEqual(["name", "options", null]);
        expect(check.courses[2]?.supplements).toEqual([true]);
    });
});
