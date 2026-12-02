/**
 * Buffet libre (prices per person, a time limit, rounds with their limits,
 * leftovers), prices by day (weekday and weekend menu), a menu that changes
 * dishes by day, group menus with a minimum, and "make it a meal".
 */

import { describe, expect, it } from "vitest";
import type { Clock } from "@polaris-app/hospitality/src/model/availability";
import { chooseModifiers, guestGroups } from "@polaris-app/hospitality/src/model/modifiers";
import { projectMenu, type MenuSource } from "@polaris-app/hospitality/src/model/public-menu";
import { basketUnit, checkRound as guestCheck, selfOrderable } from "@polaris-app/hospitality/src/model/self-order";
import { priceAt, readDayPrices, upsellFor } from "@polaris-app/hospitality/src/model/menu-days";
import { chooseSet, readSetMenu, type SetMenu } from "@polaris-app/hospitality/src/model/set-menus";
import { buffetSchema, checkRound, inRounds, minutesLeft, readBuffet, roundLimit, tierGroup, wasteTotal, type Buffet } from "@polaris-app/hospitality/src/model/buffet";

const uuid = (n: number) => `0196f1d2-0000-7000-8000-${String(n).padStart(12, "0")}`;
const SUSHI = uuid(1);
const DRINKS = uuid(2);
const NIGIRI = uuid(3);
const AREA_ID = uuid(4);

const buffet: Buffet = buffetSchema.parse({
    baseName: "Adult",
    tiers: [{ id: "kid", name: "Kids", price: 995 }, { id: "senior", name: "Senior", price: 1495 }],
    minutes: 90,
    categoryIds: [SUSHI],
    productIds: [NIGIRI],
    perRound: 5,
    maxRounds: 3,
    roundGap: 10,
    wasteCharge: 150
});
const MIN = 60_000;
const start = Date.UTC(2026, 11, 5, 13, 0);

describe("buffet libre", () => {
    it("prices each person by the tier chosen, through the same options pricing", () => {
        const group = tierGroup(buffet, 1995)!;
        const price = (tier: string) => {
            const choice = chooseModifiers([group], [tier]);
            return choice.ok ? 1995 + choice.modifiers[0]!.price : null;
        };
        expect([price("base"), price("kid"), price("senior")]).toEqual([1995, 995, 1495]);
        // A price must be chosen.
        expect(chooseModifiers([group], []).ok).toBe(false);
        expect(tierGroup({ ...buffet, tiers: [] }, 1995)).toBeNull();
    });

    it("counts the time left from the first line, never below zero, and none without a limit", () => {
        expect(minutesLeft(buffet, start, start + 30 * MIN)).toBe(60);
        expect(minutesLeft(buffet, start, start + 200 * MIN)).toBe(0);
        expect(minutesLeft({ ...buffet, minutes: 0 }, start, start + 999 * MIN)).toBeNull();
    });

    it("takes only its categories and products in a round", () => {
        expect(inRounds(buffet, { id: uuid(9), categoryId: SUSHI })).toBe(true);
        expect(inRounds(buffet, { id: NIGIRI, categoryId: DRINKS })).toBe(true);
        expect(inRounds(buffet, { id: uuid(9), categoryId: DRINKS })).toBe(false);
    });

    const state = (over: Partial<Parameters<typeof checkRound>[1]> = {}) => ({ people: 2, startedAt: start, rounds: 0, lastRoundAt: null, now: start + 5 * MIN, ...over });
    const item = (quantity: number, categoryId = SUSHI) => ({ product: { id: uuid(20), categoryId }, quantity });

    it("lets a round go within its limits, numbered", () => {
        expect(roundLimit(buffet, 2)).toBe(10);
        expect(checkRound(buffet, state(), [item(6), item(4)])).toEqual({ ok: true, round: 1 });
        expect(checkRound(buffet, state({ rounds: 1, lastRoundAt: start + 5 * MIN, now: start + 16 * MIN }), [item(2)])).toEqual({ ok: true, round: 2 });
    });

    it("refuses a round over the dishes per person, too soon, past the last round, after time, empty or outside the buffet", () => {
        expect(checkRound(buffet, state(), [item(11)])).toEqual({ ok: false, problem: "limit", limit: 10 });
        expect(checkRound(buffet, state({ rounds: 1, lastRoundAt: start + 5 * MIN, now: start + 8 * MIN }), [item(1)])).toEqual({ ok: false, problem: "wait", minutes: 7 });
        expect(checkRound(buffet, state({ rounds: 3, lastRoundAt: start }), [item(1)])).toEqual({ ok: false, problem: "rounds", limit: 3 });
        expect(checkRound(buffet, state({ now: start + 91 * MIN }), [item(1)])).toEqual({ ok: false, problem: "time" });
        expect(checkRound(buffet, state(), [])).toEqual({ ok: false, problem: "empty" });
        expect(checkRound(buffet, state(), [item(1, DRINKS)])).toEqual({ ok: false, problem: "item" });
    });

    it("charges leftovers per piece, in whole pieces", () => {
        expect(wasteTotal(buffet, 3)).toBe(450);
        expect(wasteTotal(buffet, -2)).toBe(0);
    });

    it("reads a stored buffet total: anything unreadable is no buffet", () => {
        expect(readBuffet(null)).toBeNull();
        expect(readBuffet({ baseName: "" })).toBeNull();
        expect(readBuffet({ baseName: "Adult" })).toMatchObject({ tiers: [], minutes: 0, perRound: 0 });
        expect(buffetSchema.safeParse({ ...buffet, tiers: [buffet.tiers[0], buffet.tiers[0]] }).success).toBe(false);
    });
});

describe("prices by day and time", () => {
    const at = (day: number, minute: number): Clock => ({ day, minute, date: "2026-12-05" });
    const rules = readDayPrices([
        { days: [0, 6], from: null, to: null, price: 1500 },
        { days: [1, 2, 3, 4, 5], from: 20 * 60, to: 24 * 60, price: 1350 }
    ]);

    it("takes the first rule that holds, else the menu price", () => {
        expect(priceAt(1250, rules, at(6, 13 * 60))).toBe(1500);
        expect(priceAt(1250, rules, at(3, 21 * 60))).toBe(1350);
        expect(priceAt(1250, rules, at(3, 13 * 60))).toBe(1250);
        expect(priceAt(1250, [], at(6, 0))).toBe(1250);
    });

    it("reads stored rules total", () => {
        expect(readDayPrices("junk")).toEqual([]);
        expect(readDayPrices([{ days: [], price: 1 }])).toEqual([]);
    });
});

describe("set menus: dishes by day, group minimum, make it a meal", () => {
    const BURGER = uuid(30);
    const FRIES = uuid(31);
    const SALAD = uuid(32);
    const COLA = uuid(33);
    const COMBO = uuid(34);
    const menu: SetMenu = readSetMenu({
        kind: "combo",
        minQuantity: 2,
        courses: [
            { id: "main", name: "Main", course: 1, picks: 1, options: [{ productId: BURGER, supplement: 0 }] },
            { id: "side", name: "Side", course: 1, picks: 1, options: [{ productId: FRIES, supplement: 0 }, { productId: SALAD, supplement: 100, days: [5, 6] }] },
            { id: "drink", name: "Drink", course: 0, picks: 1, options: [{ productId: COLA, supplement: 0 }] }
        ]
    })!;
    const dishOf = (id: string) => ({ id, name: id, available: true, station: "kitchen", modifiers: [] });
    const picks = (side: string) => [
        { id: uuid(40), courseId: "main", productId: BURGER, modifierIds: [] },
        { id: uuid(41), courseId: "side", productId: side, modifierIds: [] },
        { id: uuid(42), courseId: "drink", productId: COLA, modifierIds: [] }
    ];

    it("keeps its kind and minimum", () => {
        expect(menu.kind).toBe("combo");
        expect(menu.minQuantity).toBe(2);
    });

    it("offers a dish only on its days, every day when it has none", () => {
        expect(chooseSet(menu, picks(SALAD), dishOf, 5).ok).toBe(true);
        expect(chooseSet(menu, picks(SALAD), dishOf, 2)).toMatchObject({ ok: false, problem: "dish" });
        expect(chooseSet(menu, picks(FRIES), dishOf, 2).ok).toBe(true);
        // A caller that does not say the day (an older one) is not limited by it.
        expect(chooseSet(menu, picks(SALAD), dishOf).ok).toBe(true);
    });

    it("offers the combo for the difference, only where the combo offers the product", () => {
        const products = [
            { id: COMBO, name: "Burger meal", price: 950, available: true, setMenu: menu },
            { id: BURGER, name: "Burger", price: 700, available: true, setMenu: null }
        ];
        expect(upsellFor({ id: BURGER, price: 700, upsellId: COMBO }, products)).toEqual({ setId: COMBO, setName: "Burger meal", courseId: "main", extra: 250 });
        expect(upsellFor({ id: SALAD, price: 700, upsellId: COMBO }, products)).toMatchObject({ courseId: "side", extra: 350 });
        expect(upsellFor({ id: uuid(99), price: 700, upsellId: COMBO }, products)).toBeNull();
        expect(upsellFor({ id: BURGER, price: 700, upsellId: null }, products)).toBeNull();
        expect(upsellFor({ id: BURGER, price: 700, upsellId: COMBO }, [{ ...products[0]!, available: false }])).toBeNull();
    });
});

describe("the guest menu and QR rounds", () => {
    const madrid = { name: "Bar Sol", currency: "EUR", country: "ES", timeZone: "Europe/Madrid" };
    const dish = (id: string, extra: Record<string, unknown> = {}) => ({ id, categoryId: "c1", areaId: null, name: id, description: "", price: 1250, imageUrl: null, allergens: [], available: true, schedule: null, ...extra });
    const source = (over: Partial<MenuSource> = {}): MenuSource => ({ venue: madrid, categories: [{ id: "c1", name: "Menus", color: "amber", imageUrl: null }], products: [], overrides: [], picture: () => null, ...over });
    const weekend = [{ days: [0, 6], from: null, to: null, price: 1500 }];

    it("shows the price by day the guest will be charged, and a venue's own price over it", () => {
        const saturday = new Date("2026-12-05T12:00:00Z");
        const wednesday = new Date("2026-12-09T12:00:00Z");
        const products = [dish("daily", { dayPrices: weekend }), dish("own", { dayPrices: weekend })];
        const overrides = [{ productId: "own", price: 1400, available: true }];
        expect(projectMenu(source({ products, overrides }), saturday).products.map((p) => p.price)).toEqual([1500, 1400]);
        expect(projectMenu(source({ products, overrides }), wednesday).products.map((p) => p.price)).toEqual([1250, 1400]);
    });

    it("gives a phone the choices the till has, priced where the table is and without a sold-out option", () => {
        const sauces = { id: "s", name: "Sauces", min: 0, max: 2, free: 1, options: [{ id: "bbq", name: "BBQ", price: 50, prices: { [AREA_ID]: 80 } }, { id: "aioli", name: "Aioli", price: 60 }] };
        const groups = guestGroups([sauces], { soldOut: new Set(["aioli"]), priceKeys: [AREA_ID] });
        expect(groups).toEqual([{ ...sauces, options: [{ id: "bbq", name: "BBQ", price: 80 }] }]);
        const menu = projectMenu(source({ products: [dish("burger")], orderable: true, groupsOf: () => groups }), new Date("2026-12-09T12:00:00Z"));
        expect(menu.products[0]!.groups).toEqual(groups);
    });

    it("prices the basket's free picks as the server will, and checks a round with the table's prices and sold-out options", () => {
        const groups = [{ id: "s", name: "Sauces", min: 0, max: 2, free: 1, options: [{ id: "bbq", name: "BBQ", price: 50, prices: { [AREA_ID]: 80 } }, { id: "mayo", name: "Mayo", price: 50 }] }];
        expect(basketUnit({ productId: "b", modifierIds: ["bbq", "mayo"] }, new Map([["b", { id: "b", price: 700, soldOut: false, groups }]]))).toBe(750);
        const item = { id: "b", name: "Burger", price: 700, available: true, onSale: true, groups, context: { soldOut: new Set(["mayo"]), priceKeys: [AREA_ID] } };
        const line = (ids: string[]) => ({ productId: "b", quantity: 1, modifierIds: ids, note: "" });
        expect(guestCheck([line(["mayo"])], new Map([["b", item]]))).toMatchObject({ ok: false, invalid: ["b"] });
        expect(guestCheck([line(["bbq"])], new Map([["b", { ...item, groups: [{ ...groups[0]!, free: 0 }] }]]))).toMatchObject({ ok: true, total: 780 });
    });

    it("lets a phone order a buffet by the price per person", () => {
        const tiers = tierGroup(buffet, 1995)!;
        const item = { id: "buf", name: "Buffet", price: 1995, available: true, onSale: true, groups: [tiers] };
        expect(guestCheck([{ productId: "buf", quantity: 2, modifierIds: ["kid"], note: "" }], new Map([["buf", item]]))).toMatchObject({ ok: true, total: 2 * 995 });
        expect(selfOrderable({ buffet: { baseName: "Adult" } })).toBe(true);
    });
});
