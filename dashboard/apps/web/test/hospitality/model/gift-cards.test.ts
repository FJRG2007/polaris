/**
 * Gift cards and vouchers, the pure rules: codes no one can guess and whose
 * typos are caught, the reason a card cannot be taken, what a gift card can
 * pay while other checks hold part of it, and what a voucher takes off a check
 * under each of its limits - never more than a line, the same in any order.
 */

import { describe, expect, it } from "vitest";
import * as gift from "@polaris-app/hospitality/src/model/gift-cards";
import type { PromoLine } from "@polaris-app/hospitality/src/model/promotions";
import { cardTicket } from "@polaris-app/hospitality/src/model/gift-card-ticket";
import { ticketDocumentSchema } from "@polaris-app/hospitality/src/model/print-contract";

const DRINKS = "0196f1d2-0000-7000-8000-00000000c001";
const FOOD = "0196f1d2-0000-7000-8000-00000000c002";
const BEER = "0196f1d2-0000-7000-8000-00000000p001";

const line = (id: string, categoryId: string, unitPrice: number, quantity = 1, extra: Partial<PromoLine> = {}): PromoLine => ({
    id, productId: id === "beer" ? BEER : null, categoryId, unitPrice, quantity, orderedAt: 0, ...extra
});
const clock = { day: 5, minute: 20 * 60, date: "2026-12-04" };
const ctx = { channel: "dineIn" as const, clock, covers: 4 };
const rules = (r: Partial<gift.VoucherRules> & { discount: gift.VoucherRules["discount"] }) => gift.voucherRules.parse(r);
const sum = (m: ReadonlyMap<string, number>) => [...m.values()].reduce((a, b) => a + b, 0);

describe("gift card codes", () => {
    it("are 16 characters of the alphabet, and read back as themselves", () => {
        for (let i = 0; i < 200; i += 1) {
            const code = gift.newCode();
            expect(code).toMatch(/^[23456789ABCDEFGHJKMNPQRSTVWXYZ]{16}$/);
            expect(gift.readCode(code)).toBe(code);
        }
    });

    it("never use a look-alike character", () => {
        expect(gift.CODE_ALPHABET).not.toMatch(/[01ILOU]/);
    });

    it("read typed with dashes, spaces and lower case", () => {
        const code = gift.newCode();
        expect(gift.readCode(` ${gift.formatCode(code).toLowerCase()} `)).toBe(code);
        expect(gift.formatCode(code)).toMatch(/^.{4}-.{4}-.{4}-.{4}$/);
    });

    it("catch every single wrong character", () => {
        const code = gift.newCode();
        for (let at = 0; at < code.length; at += 1) {
            for (const c of gift.CODE_ALPHABET) {
                if (c === code[at]) continue;
                expect(gift.readCode(code.slice(0, at) + c + code.slice(at + 1))).toBeNull();
            }
        }
    });

    it("refuse what is too short, too long, or outside the alphabet", () => {
        const code = gift.newCode();
        expect(gift.readCode(code.slice(1))).toBeNull();
        expect(gift.readCode(`${code}2`)).toBeNull();
        expect(gift.readCode(`O${code.slice(1)}`)).toBeNull();
        expect(gift.readCode("")).toBeNull();
    });

    it("draw every character evenly: a byte past the last full round is drawn again", () => {
        // A source that only ever gives 255 (past 240) and then 0..29 in turn.
        let calls = 0;
        const code = gift.newCode((bytes) => {
            calls += 1;
            bytes.fill(255);
            if (calls > 1) bytes.forEach((_, i) => (bytes[i] = i % 30));
            return bytes;
        });
        expect(code.slice(0, 15)).toBe(gift.CODE_ALPHABET.slice(0, 15));
        expect(gift.readCode(code)).toBe(code);
    });
});

describe("whether a card can be taken", () => {
    const card: gift.CardState = { kind: "giftCard", status: "active", venueId: "v1", venueIds: [], balance: 5000, uses: 0, maxUses: 0, startsOn: null, expiresOn: "2026-12-31" };
    const at = { venueId: "v1", date: "2026-12-04" };

    it("says why not, one reason at a time", () => {
        expect(gift.cardRefusal(card, at)).toBeNull();
        expect(gift.cardRefusal({ ...card, status: "void" }, at)).toBe("void");
        expect(gift.cardRefusal({ ...card, venueIds: ["v2"] }, at)).toBe("otherVenue");
        expect(gift.cardRefusal({ ...card, venueIds: ["v1", "v2"] }, at)).toBeNull();
        expect(gift.cardRefusal({ ...card, startsOn: "2026-12-05" }, at)).toBe("notYet");
        expect(gift.cardRefusal(card, { ...at, date: "2027-01-01" })).toBe("expired");
        expect(gift.cardRefusal(card, { ...at, date: "2026-12-31" })).toBeNull();
        expect(gift.cardRefusal({ ...card, balance: 0 }, at)).toBe("empty");
        expect(gift.cardRefusal({ ...card, kind: "voucher", balance: 0, maxUses: 1, uses: 1 }, at)).toBe("usedUp");
        expect(gift.cardRefusal({ ...card, kind: "voucher", balance: 0, maxUses: 0, uses: 40 }, at)).toBeNull();
    });

    it("counts other checks' holds against a gift card until they expire, never its own", () => {
        const holds = [{ orderId: "a", amount: 2000, expiresAt: 100 }, { orderId: "b", amount: 1000, expiresAt: 50 }];
        expect(gift.available(5000, holds, "c", 10)).toBe(2000);
        expect(gift.available(5000, holds, "a", 10)).toBe(4000);
        expect(gift.available(5000, holds, "c", 60)).toBe(3000);
        expect(gift.available(1000, holds, "c", 10)).toBe(0);
    });

    it("keeps a single-use voucher's last use for the check holding it", () => {
        const voucher = { ...card, kind: "voucher", maxUses: 1 };
        expect(gift.voucherHeldElsewhere(voucher, [{ orderId: "a", amount: 0, expiresAt: 100 }], "b", 10)).toBe(true);
        expect(gift.voucherHeldElsewhere(voucher, [{ orderId: "a", amount: 0, expiresAt: 100 }], "a", 10)).toBe(false);
        expect(gift.voucherHeldElsewhere(voucher, [{ orderId: "a", amount: 0, expiresAt: 5 }], "b", 10)).toBe(false);
        expect(gift.voucherHeldElsewhere({ ...voucher, maxUses: 0 }, [{ orderId: "a", amount: 0, expiresAt: 100 }], "b", 10)).toBe(false);
    });
});

describe("what a voucher takes off a check", () => {
    const check = [line("beer", DRINKS, 300, 2), line("wine", DRINKS, 450), line("steak", FOOD, 2200), line("salad", FOOD, 900)];

    it("a percent on drinks only", () => {
        const r = gift.voucherDiscount(rules({ discount: "percent", value: 2000, categoryIds: [DRINKS] }), check, ctx);
        expect(r.refusal).toBeNull();
        expect(Object.fromEntries(r.lines)).toEqual({ beer: 120, wine: 90 });
    });

    it("drinks apart: everything but them", () => {
        const r = gift.voucherDiscount(rules({ discount: "percent", value: 1000, excludeCategoryIds: [DRINKS] }), check, ctx);
        expect(Object.fromEntries(r.lines)).toEqual({ steak: 220, salad: 90 });
    });

    it("an amount off, shared over the lines and never more than they come to", () => {
        const r = gift.voucherDiscount(rules({ discount: "amount", value: 1000, categoryIds: [FOOD] }), check, ctx);
        expect(r.off).toBe(1000);
        expect(sum(r.lines)).toBe(1000);
        const big = gift.voucherDiscount(rules({ discount: "amount", value: 50_000, categoryIds: [DRINKS] }), check, ctx);
        expect(big.off).toBe(1050);
    });

    it("free items: the dearest first, as many as it gives", () => {
        const r = gift.voucherDiscount(rules({ discount: "item", value: 2, categoryIds: [DRINKS] }), check, ctx);
        expect(Object.fromEntries(r.lines)).toEqual({ wine: 450, beer: 300 });
    });

    it("2x1: the cheaper of each pair is free", () => {
        const r = gift.voucherDiscount(rules({ discount: "multibuy", buy: 2, pay: 1, categoryIds: [FOOD] }), check, ctx);
        expect(Object.fromEntries(r.lines)).toEqual({ salad: 900 });
    });

    it("refuses below the minimum spend, measured on the whole check", () => {
        expect(gift.voucherDiscount(rules({ discount: "percent", value: 1000, minSpend: 5000 }), check, ctx).refusal).toBe("minSpend");
        expect(gift.voucherDiscount(rules({ discount: "percent", value: 1000, minSpend: 4000 }), check, ctx).refusal).toBeNull();
    });

    it("for one guest of four: a quarter of what the table would get, and asks for the guests when none are set", () => {
        const one = rules({ discount: "percent", value: 1000, maxCovers: 1 });
        // 10% line by line: 60 + 45 + 220 + 90.
        expect(gift.voucherDiscount(one, check, { ...ctx, covers: 1 }).off).toBe(415);
        expect(gift.voucherDiscount(one, check, ctx).off).toBe(Math.floor(415 / 4));
        expect(gift.voucherDiscount(one, check, { ...ctx, covers: 0 }).refusal).toBe("covers");
    });

    it("caps at its maximum, still adding up line by line", () => {
        const r = gift.voucherDiscount(rules({ discount: "percent", value: 5000, maxOff: 777 }), check, ctx);
        expect(r.off).toBe(777);
        expect(sum(r.lines)).toBe(777);
    });

    it("leaves alone lines a promotion took, lines with their own discount, and voided ones", () => {
        const lines = [line("a", FOOD, 1000), line("b", FOOD, 1000, 1, { discount: { kind: "percent", value: 1000 } }), line("c", FOOD, 1000, 1, { status: "void" }), line("d", FOOD, 1000)];
        const r = gift.voucherDiscount(rules({ discount: "percent", value: 1000 }), lines, { ...ctx, taken: new Set(["d"]) });
        expect(Object.fromEntries(r.lines)).toEqual({ a: 100 });
        expect(gift.voucherDiscount(rules({ discount: "percent", value: 1000 }), [lines[3]!], { ...ctx, taken: new Set(["d"]) }).refusal).toBe("nothingEligible");
    });

    it("keeps to its days, hours and kind of order", () => {
        const lunch = rules({ discount: "percent", value: 1000, fromMinute: 12 * 60, toMinute: 16 * 60 });
        expect(gift.voucherDiscount(lunch, check, ctx).refusal).toBe("notNow");
        expect(gift.voucherDiscount(lunch, check, { ...ctx, clock: { ...clock, minute: 13 * 60 } }).refusal).toBeNull();
        expect(gift.voucherDiscount(rules({ discount: "percent", value: 1000, days: [1, 2] }), check, ctx).refusal).toBe("notNow");
        expect(gift.voucherDiscount(rules({ discount: "percent", value: 1000, channels: ["takeaway"] }), check, ctx).refusal).toBe("channel");
    });

    it("gives the same in any order, and never takes a line below zero", () => {
        const kinds: gift.VoucherRules[] = [
            rules({ discount: "percent", value: 3333 }),
            rules({ discount: "amount", value: 2345 }),
            rules({ discount: "item", value: 3 }),
            rules({ discount: "multibuy", buy: 3, pay: 2 }),
            rules({ discount: "percent", value: 10_000, maxCovers: 3, maxOff: 4000 })
        ];
        let seed = 7;
        const rand = () => ((seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648) / 2_147_483_648);
        for (let round = 0; round < 200; round += 1) {
            const lines = Array.from({ length: 1 + Math.floor(rand() * 8) }, (_, i) => line(`l${i}`, rand() < 0.5 ? DRINKS : FOOD, 1 + Math.floor(rand() * 3000), 1 + Math.floor(rand() * 4)));
            const shuffled = [...lines].sort(() => rand() - 0.5);
            const covers = 1 + Math.floor(rand() * 6);
            for (const r of kinds) {
                const a = gift.voucherDiscount(r, lines, { ...ctx, covers });
                const b = gift.voucherDiscount(r, shuffled, { ...ctx, covers });
                for (const l of lines) expect(a.lines.get(l.id) ?? 0).toBeLessThanOrEqual(l.unitPrice * l.quantity);
                expect(sum(a.lines)).toBe(a.off);
                expect(Object.fromEntries(b.lines)).toEqual(Object.fromEntries(a.lines));
            }
        }
    });
});

describe("voucher rules as saved", () => {
    it("refuse a discount that cannot be one", () => {
        expect(gift.voucherRules.safeParse({ discount: "percent", value: 0 }).success).toBe(false);
        expect(gift.voucherRules.safeParse({ discount: "percent", value: 10_001 }).success).toBe(false);
        expect(gift.voucherRules.safeParse({ discount: "amount", value: 0 }).success).toBe(false);
        expect(gift.voucherRules.safeParse({ discount: "item", value: 0 }).success).toBe(false);
        expect(gift.voucherRules.safeParse({ discount: "multibuy", buy: 2, pay: 2 }).success).toBe(false);
        expect(gift.voucherRules.safeParse({ discount: "multibuy", buy: 2, pay: 1 }).success).toBe(true);
    });

    it("read total: unreadable is none, never a crash", () => {
        expect(gift.readRules(null)).toBeNull();
        expect(gift.readRules({ discount: "bogus" })).toBeNull();
        expect(gift.readRules({ discount: "percent", value: 1500 })?.value).toBe(1500);
    });

    it("refuse dates in the wrong order and a gift card under 1.00", () => {
        const base = { id: crypto.randomUUID(), moveId: crypto.randomUUID(), venueId: crypto.randomUUID(), method: "cash" };
        expect(gift.sellGiftCardInput.safeParse({ ...base, amount: 2000 }).success).toBe(true);
        expect(gift.sellGiftCardInput.safeParse({ ...base, amount: 99 }).success).toBe(false);
        expect(gift.sellGiftCardInput.safeParse({ ...base, amount: 2000, startsOn: "2027-01-02", expiresOn: "2027-01-01" }).success).toBe(false);
    });

    it("say what they give, the same on screen and on paper", () => {
        const r = rules({ discount: "percent", value: 1500, categoryIds: [DRINKS], minSpend: 2000, maxCovers: 2, fromMinute: 1080, toMinute: 1200 });
        const say = (key: string, values: Record<string, string | number>) => `${key}:${JSON.stringify(values)}`;
        const text = gift.ruleParts(r).map((p) => gift.ruleSentence(p, say, (c) => `${c / 100} EUR`));
        expect(text).toEqual([
            'gift.rules.percent:{"rate":"15%"}',
            'gift.rules.only:{"count":1}',
            'gift.rules.minSpend:{"amount":"20 EUR"}',
            'gift.rules.covers:{"count":2}',
            'gift.rules.hours:{"from":"18:00","to":"20:00"}'
        ]);
    });
});

describe("dates and the liability", () => {
    it("expiry months clamp to the month's end", () => {
        expect(gift.addMonths("2026-01-31", 1)).toBe("2026-02-28");
        expect(gift.addMonths("2027-12-15", 12)).toBe("2028-12-15");
        expect(gift.addMonths("2026-08-31", 6)).toBe("2027-02-28");
    });

    it("owes what live gift cards hold; expired money is apart; vouchers and void cards owe nothing", () => {
        const l = gift.liability([
            { kind: "giftCard", status: "active", balance: 2500, expiresOn: null },
            { kind: "giftCard", status: "active", balance: 1000, expiresOn: "2026-12-31" },
            { kind: "giftCard", status: "active", balance: 700, expiresOn: "2026-01-01" },
            { kind: "giftCard", status: "active", balance: 0, expiresOn: null },
            { kind: "giftCard", status: "void", balance: 900, expiresOn: null },
            { kind: "voucher", status: "active", balance: 0, expiresOn: null }
        ], "2026-12-04");
        expect(l).toEqual({ outstanding: 3500, live: 2, expired: 700, expiredCards: 1 });
    });

    it("shows a card's state on a day", () => {
        const card: gift.CardState = { kind: "voucher", status: "active", venueId: "v", venueIds: [], balance: 0, uses: 1, maxUses: 1, startsOn: null, expiresOn: null };
        expect(gift.cardStatus(card, "2026-12-04")).toBe("spent");
        expect(gift.cardStatus({ ...card, uses: 0, expiresOn: "2026-01-01" }, "2026-12-04")).toBe("expired");
        expect(gift.cardStatus({ ...card, status: "void" }, "2026-12-04")).toBe("void");
        expect(gift.cardStatus({ ...card, kind: "giftCard", balance: 10, maxUses: 0 }, "2026-12-04")).toBe("live");
    });
});

describe("the printed card", () => {
    const say = (key: string) => key;
    it("is a valid ticket with the code in big type and as a QR", () => {
        const code = gift.newCode();
        const doc = cardTicket({ kind: "giftCard", venueName: "Bar Sol", currency: "EUR", locale: "es-ES", code, balance: 5000, label: "", recipient: "Ana", message: "Feliz cumple", rules: null, maxUses: 0, startsOn: null, expiresOn: "2027-12-04" }, say);
        const parsed = ticketDocumentSchema.parse(doc);
        expect(parsed.qr).toBe(code);
        expect(parsed.footer.some((f) => f.text === gift.formatCode(code) && f.large)).toBe(true);
        expect(parsed.rows[0]).toMatchObject({ label: "gift.value", amount: 5000 });
        expect(parsed.meta).toContainEqual({ label: "gift.for", value: "Ana" });
    });

    it("lists a voucher's rules instead of a value", () => {
        const doc = cardTicket({ kind: "voucher", venueName: "Bar Sol", currency: "EUR", locale: "es-ES", code: gift.newCode(), balance: 0, label: "Navidad", recipient: "", message: "", rules: { discount: "percent", value: 1000 }, maxUses: 1, startsOn: null, expiresOn: null }, say);
        const parsed = ticketDocumentSchema.parse(doc);
        expect(parsed.rows.map((r) => r.label)).toEqual(["gift.rules.percent"]);
        expect(parsed.meta).toContainEqual({ label: "gift.until", value: "gift.noExpiry" });
    });
});
