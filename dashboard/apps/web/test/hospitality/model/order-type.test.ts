/**
 * Kitchen tickets by order type (owner, 2026-12-07): every type an order has
 * gets a look, an icon and a word - never the colour alone - drawn only with
 * design tokens and kept at WCAG AA in every theme a person can pick (dark,
 * light, system both ways, midnight, graphite), and a printed station order
 * says the type large at the top.
 */

import { join } from "node:path";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CHANNELS } from "@polaris-app/hospitality/src/model/availability";
import { kitchenTicket, type PrintOrder, type TicketWords } from "@polaris-app/hospitality/src/model/order-tickets";
import { ORDER_TYPES, ORDER_TYPE_STYLE, orderTypeOf } from "@polaris-app/hospitality/src/model/order-type";
import { COVERED_THEMES, THEMES, hasToken, tokenContrast } from "../helpers/theme-tokens";

const messages = (locale: string) => JSON.parse(readFileSync(join(process.cwd(), `../hospitality/messages/${locale}/hospitality.json`), "utf8"));

describe("the colouring map", () => {
    it("covers every order type there is", () => {
        expect([...ORDER_TYPES].sort()).toEqual([...CHANNELS].sort());
        for (const type of ORDER_TYPES) expect(ORDER_TYPE_STYLE[type]).toBeDefined();
    });

    it("gives each type its own look, icon and word", () => {
        const styles = ORDER_TYPES.map((type) => ORDER_TYPE_STYLE[type]);
        expect(new Set(styles.map((s) => s.band)).size).toBe(ORDER_TYPES.length);
        expect(new Set(styles.map((s) => s.icon)).size).toBe(ORDER_TYPES.length);
        expect(new Set(styles.map((s) => s.label)).size).toBe(ORDER_TYPES.length);
    });

    it("resolves to design tokens only: no palette colour, no hex, no per-theme override", () => {
        const tokenClass = /^(?:ring-(?:2|inset)|(?:bg|text|ring|border)-(?:foreground|background|primary|primary-foreground|accent|accent-foreground|muted|muted-foreground|card|success|warning|danger)(?:-(?:ink|soft|edge|solid|foreground))?(?:\/\d+)?)$/;
        for (const type of ORDER_TYPES) {
            const style = ORDER_TYPE_STYLE[type];
            for (const name of style.band.split(/\s+/)) expect(name, `${type}: ${name}`).toMatch(tokenClass);
            expect(style.band, type).not.toMatch(/#|dark:|light:/);
            // The pair the test measures is the pair the classes draw.
            expect(style.band).toContain(`bg-${style.tokens.fill}${style.tokens.alpha < 1 ? `/${Math.round(style.tokens.alpha * 100)}` : ""}`);
            expect(style.band).toContain(`text-${style.tokens.text}`);
            for (const [theme, values] of Object.entries(THEMES)) {
                expect(hasToken(values, style.tokens.fill), `${theme} --${style.tokens.fill}`).toBe(true);
                expect(hasToken(values, style.tokens.text), `${theme} --${style.tokens.text}`).toBe(true);
            }
        }
    });

    it("keeps every band at AA (4.5:1) in every theme a person can pick", () => {
        expect(Object.keys(THEMES).length).toBeGreaterThan(COVERED_THEMES.length);
        for (const type of ORDER_TYPES) {
            const { text, fill, alpha } = ORDER_TYPE_STYLE[type].tokens;
            for (const [theme, values] of Object.entries(THEMES)) expect(tokenContrast(values, text, fill, alpha), `${type} in ${theme}`).toBeGreaterThanOrEqual(4.5);
        }
    });

    it("names every type in both languages, screen and paper", () => {
        for (const locale of ["en-US", "es-ES"]) {
            const m = messages(locale);
            for (const type of ORDER_TYPES) {
                expect(m.orderType[type], `${locale} orderType.${type}`).toEqual(expect.any(String));
                expect(m.print.order.types[type], `${locale} print.order.types.${type}`).toEqual(expect.any(String));
            }
        }
    });

    it("measures contrast as WCAG does", () => {
        const dark = THEMES.dark!;
        expect(tokenContrast(dark, "foreground", "foreground")).toBeCloseTo(1, 5);
        expect(tokenContrast(dark, "foreground", "background")).toBeGreaterThan(10);
    });
});

describe("orderTypeOf", () => {
    it("takes the type a ticket carries", () => {
        expect(orderTypeOf({ type: "delivery" })).toBe("delivery");
        expect(orderTypeOf({ type: "dineIn" })).toBe("dineIn");
    });

    it("tells it from the check otherwise", () => {
        expect(orderTypeOf({ tableId: "t1", channel: "" })).toBe("dineIn");
        expect(orderTypeOf({ tableId: null, channel: "" })).toBe("takeaway");
        expect(orderTypeOf({ tableId: null, channel: "delivery" })).toBe("delivery");
        expect(orderTypeOf({ type: "spaceship", tableId: "t1" })).toBe("dineIn");
    });
});

describe("the printed station order", () => {
    const words = { date: "Date", covers: "Guests", waiter: "Waiter", note: "Note", course: (c: number) => `Course ${c}`, takeaway: "TAKEAWAY", delivery: "DELIVERY" } as unknown as TicketWords;
    const order = (extra: Partial<PrintOrder>): PrintOrder => ({
        ticketNo: null, place: "T4", covers: 2, waiterName: "", note: "", discount: null, taxIncluded: true, payments: [], lines: [], ...extra
    });
    const line = { id: "l1", name: "Paella", quantity: 1, unitPrice: 0, taxRateBp: 1000, modifiers: [], discount: null, note: "", course: 1, station: "kitchen", status: "sent" };
    const header = (o: PrintOrder, w: TicketWords = words) =>
        kitchenTicket({ stationName: "Kitchen", order: o, lines: [line], locale: "en-US", at: new Date(0), words: w }).header ?? [];

    it("prints the type large and framed when the order says which it is", () => {
        const typed = { ...words, orderType: (type: string) => ({ dineIn: "DINE IN", takeaway: "TAKEAWAY", delivery: "DELIVERY" })[type] ?? type } as TicketWords;
        for (const [channel, text] of [["dineIn", "DINE IN"], ["takeaway", "TAKEAWAY"], ["delivery", "DELIVERY"]] as const) {
            const banner = header(order({ channel }), typed).find((h) => h.text === `*** ${text} ***`);
            expect(banner, channel).toMatchObject({ bold: true, large: true, align: "center" });
        }
    });

    it("prints the type once, not again as the old takeaway line", () => {
        const typed = { ...words, orderType: () => "TAKEAWAY" } as TicketWords;
        const texts = header(order({ channel: "takeaway", pickupNo: 12, place: "#12" }), typed).map((h) => h.text);
        expect(texts.filter((t) => t.includes("TAKEAWAY"))).toEqual(["*** TAKEAWAY ***"]);
    });

    it("keeps the lines it always printed when the order does not say its type", () => {
        const texts = header(order({ pickupNo: 12, place: "#12" })).map((h) => h.text);
        expect(texts).toEqual(["Kitchen", "TAKEAWAY", "#12"]);
    });
});
