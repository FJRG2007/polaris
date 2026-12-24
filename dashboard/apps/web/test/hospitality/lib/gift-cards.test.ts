/**
 * Gift cards and vouchers on the server, against an in-memory stand-in for the
 * tables: a sale stores the card's hash and never its code and sells once on
 * a retry; a payment spends no more than the card holds less other checks'
 * holds, and a second spend of the same money is refused; a voucher says why
 * it cannot apply, holds its use for its check and is spent only when it took
 * something off; a refund goes back onto the card; a new code moves the
 * balance and voids the old one.
 *
 * No PostgreSQL here: the row lock and the CHECK constraints that back these
 * rules in the database are not exercised.
 */

import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as gift from "@polaris-app/hospitality/src/model/gift-cards";

const VENUE = "0196f1d2-0000-7000-8000-0000000000v1";
const ORDER = "0196f1d2-0000-7000-8000-0000000000o1";
const OTHER = "0196f1d2-0000-7000-8000-0000000000o2";

type Row = Record<string, unknown> & { id: string };
const db = vi.hoisted(() => ({
    cards: [] as Row[],
    moves: [] as Row[],
    holds: [] as Row[],
    shift: { id: "shift-1" } as { id: string } | null,
    order: null as Row | null,
    lines: [] as Row[],
    reprice: vi.fn(async () => undefined),
    audit: vi.fn(async () => undefined),
    seq: 0
}));

function matches(row: Row, where: Record<string, unknown>): boolean {
    return Object.entries(where).every(([k, v]) => {
        if (k === "OR") return (v as Record<string, unknown>[]).some((w) => matches(row, w));
        if (k === "cardId_orderId") return row.cardId === (v as Row).cardId && row.orderId === (v as Row).orderId;
        if (v && typeof v === "object" && !Array.isArray(v)) {
            const op = v as Record<string, unknown>;
            if ("in" in op) return (op.in as unknown[]).includes(row[k]);
            if ("lt" in op) return (row[k] as number) < (op.lt as number);
            if ("not" in op) return row[k] !== op.not;
            return true;
        }
        return row[k] === v;
    });
}

function table(rows: () => Row[]) {
    return {
        findUnique: vi.fn(async ({ where }: { where: Record<string, unknown> }) => rows().find((r) => matches(r, where)) ?? null),
        findUniqueOrThrow: vi.fn(async ({ where }: { where: Record<string, unknown> }) => {
            const found = rows().find((r) => matches(r, where));
            if (!found) throw new Error("missing");
            return found;
        }),
        findMany: vi.fn(async ({ where }: { where?: Record<string, unknown> } = {}) => rows().filter((r) => matches(r, where ?? {}))),
        create: vi.fn(async ({ data }: { data: Row }) => {
            const row = { createdAt: new Date(), ...data, id: data.id ?? `id-${++db.seq}` } as Row;
            rows().push(row);
            return row;
        }),
        update: vi.fn(async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
            const row = rows().find((r) => matches(r, where))!;
            for (const [k, v] of Object.entries(data)) {
                row[k] = v && typeof v === "object" && "increment" in (v as object) ? (row[k] as number) + (v as { increment: number }).increment : v;
            }
            return row;
        }),
        updateMany: vi.fn(async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
            const hit = rows().filter((r) => matches(r, where));
            for (const row of hit) for (const [k, v] of Object.entries(data)) row[k] = v && typeof v === "object" && "increment" in (v as object) ? (row[k] as number) + (v as { increment: number }).increment : v;
            return { count: hit.length };
        }),
        upsert: vi.fn(async ({ where, create, update }: { where: Record<string, unknown>; create: Row; update: Row }) => {
            const row = rows().find((r) => matches(r, where));
            if (row) return Object.assign(row, update);
            const made = { createdAt: new Date(), ...create, id: create.id ?? `id-${++db.seq}` } as Row;
            rows().push(made);
            return made;
        }),
        deleteMany: vi.fn(async ({ where }: { where: Record<string, unknown> }) => {
            const keep = rows().filter((r) => !matches(r, where));
            const count = rows().length - keep.length;
            rows().splice(0, rows().length, ...keep);
            return { count };
        })
    };
}

vi.mock("@polaris/db", () => {
    const client = {
        hospitalityVenue: { findUnique: vi.fn(async () => ({ timeZone: "Europe/Madrid", country: "ES", currency: "EUR" })) },
        hospitalityShift: { findFirst: vi.fn(async () => db.shift) },
        hospitalityGiftCard: table(() => db.cards),
        hospitalityGiftCardMove: table(() => db.moves),
        hospitalityGiftCardHold: table(() => db.holds),
        hospitalityOrder: {
            findUnique: vi.fn(async () => (db.order ? { ...db.order, lines: db.lines } : null)),
            update: vi.fn(async ({ data }: { data: Row }) => Object.assign(db.order!, data)),
            findMany: vi.fn(async () => [])
        },
        hospitalityProduct: { findMany: vi.fn(async () => []) },
        hospitalityOrderLine: {
            aggregate: vi.fn(async ({ where }: { where: Record<string, unknown> }) => ({ _sum: { promoOff: db.lines.filter((l) => matches(l, where)).reduce((s, l) => s + (l.promoOff as number), 0) } }))
        }
    };
    // A refused transaction leaves nothing behind, as PostgreSQL rolls it back.
    const transaction = async (run: (t: unknown) => Promise<unknown>) => {
        const keep = [db.cards, db.moves, db.holds, db.lines].map((rows) => rows.map((ref) => ({ ref, copy: { ...ref } })));
        const order = db.order ? { ...db.order } : null;
        try {
            return await run(client);
        } catch (error) {
            [db.cards, db.moves, db.holds, db.lines].forEach((rows, i) => rows.splice(0, rows.length, ...keep[i]!.map(({ ref, copy }) => Object.assign(ref, copy))));
            if (db.order && order) Object.assign(db.order, order);
            throw error;
        }
    };
    return { Prisma: { DbNull: "DbNull" }, prisma: { ...client, $transaction: vi.fn(transaction) } };
});
vi.mock("@polaris-app/hospitality/src/lib/live", () => ({ publishHospitalityChange: vi.fn() }));
vi.mock("@polaris-app/hospitality/src/lib/pricing", () => ({ repriceOrder: db.reprice }));
vi.mock("@polaris-app/hospitality/src/lib/audit", async (load) => ({ ...(await load<object>()), audit: db.audit, touchOrder: vi.fn(async () => undefined) }));

const cards = await import("@polaris-app/hospitality/src/lib/gift-cards");
const tx = (await import("@polaris/db")).prisma as never;
const { voucherName } = await import("@polaris-app/hospitality/src/lib/voucher-pricing");
const actor = { id: "u", name: "Ana" };
const hash = (code: string) => createHash("sha256").update(code).digest("hex");

async function sell(amount: number, extra: Partial<gift.SellGiftCardInput> = {}) {
    const code = gift.newCode();
    const input = { id: crypto.randomUUID(), moveId: crypto.randomUUID(), venueId: VENUE, amount, method: "cash" as const, recipient: "", message: "", startsOn: null, expiresOn: null, venueIds: [], ...extra };
    await cards.sellGiftCard({ ...input, code }, actor);
    return { code, input };
}

function voucher(rules: Partial<gift.VoucherRules> & { discount: gift.VoucherRules["discount"] }, extra: Partial<Row> = {}) {
    const code = gift.newCode();
    const row: Row = {
        id: crypto.randomUUID(), venueId: VENUE, venueIds: [], kind: "voucher", codeHash: hash(code), last4: code.slice(-4), label: "Navidad", recipient: "", message: "",
        status: "active", loaded: 0, balance: 0, rules: gift.voucherRules.parse(rules), uses: 0, maxUses: 1, startsOn: null, expiresOn: null, voidReason: "",
        replacedBy: null, reissuedFrom: null, byName: "", createdAt: new Date(), batchId: null, ...extra
    };
    db.cards.push(row);
    return { code, row };
}

function openCheck(lines: Array<{ id: string; unitPrice: number; quantity?: number }>) {
    db.order = { id: ORDER, venueId: VENUE, status: "open", tableId: "t", channel: null, covers: 2, voucherId: null };
    db.lines = lines.map((l) => ({ productId: null, modifiers: [], discount: null, status: "sent", createdAt: new Date(), promoOff: 0, promoName: "", quantity: 1, setOf: null, orderId: ORDER, ...l }));
}

describe("selling a gift card", () => {
    beforeEach(() => {
        db.cards.length = 0; db.moves.length = 0; db.holds.length = 0; db.shift = { id: "shift-1" };
    });

    it("keeps the code's hash and last four, never the code, and puts the money in the shift", async () => {
        const { code, input } = await sell(5000);
        const card = db.cards[0]!;
        expect(card.codeHash).toBe(hash(code));
        expect(card.last4).toBe(code.slice(-4));
        expect(JSON.stringify(db.cards)).not.toContain(code);
        expect(card).toMatchObject({ kind: "giftCard", balance: 5000, loaded: 5000 });
        expect(db.moves).toEqual([expect.objectContaining({ id: input.moveId, kind: "issue", amount: 5000, method: "cash", shiftId: "shift-1" })]);
    });

    it("sells once when the same sale is sent again", async () => {
        const { code, input } = await sell(3000);
        await cards.sellGiftCard({ ...input, code }, actor);
        expect(db.cards).toHaveLength(1);
        expect(db.moves).toHaveLength(1);
    });

    it("needs an open till and a well-formed code", async () => {
        db.shift = null;
        await expect(sell(3000)).rejects.toThrow("till.noShift");
        db.shift = { id: "shift-1" };
        const bad = { id: crypto.randomUUID(), moveId: crypto.randomUUID(), venueId: VENUE, amount: 3000, method: "cash" as const, recipient: "", message: "", startsOn: null, expiresOn: null, venueIds: [] };
        await expect(cards.sellGiftCard({ ...bad, code: "AAAA-AAAA" }, actor)).rejects.toThrow("gift.refusals.typo");
    });
});

describe("paying with a gift card", () => {
    beforeEach(() => {
        db.cards.length = 0; db.moves.length = 0; db.holds.length = 0; db.shift = { id: "shift-1" };
    });
    const spend = (code: string, amount: number, orderId = ORDER) =>
        cards.spendGiftCard(tx, { code, amount, paymentId: crypto.randomUUID(), orderId, venueId: VENUE, shiftId: "shift-1" }, actor);

    it("takes the amount off and records the move against the payment", async () => {
        const { code } = await sell(5000);
        await spend(code, 1800);
        expect(db.cards[0]!.balance).toBe(3200);
        expect(db.moves.at(-1)).toMatchObject({ kind: "redeem", amount: -1800, balanceAfter: 3200, orderId: ORDER });
    });

    it("never spends the same money twice", async () => {
        const { code } = await sell(2000);
        await spend(code, 1500);
        await expect(spend(code, 1500, OTHER)).rejects.toThrow("gift.refusals.short");
        await spend(code, 500, OTHER);
        await expect(spend(code, 1, OTHER)).rejects.toThrow("gift.refusals.empty");
        expect(db.cards[0]!.balance).toBe(0);
    });

    it("leaves what another check holds, and spends this check's own hold", async () => {
        const { code } = await sell(5000);
        await cards.lookUp(VENUE, code, actor, { orderId: OTHER, amount: 4000 });
        expect(db.holds).toHaveLength(1);
        await expect(spend(code, 1500)).rejects.toThrow("gift.refusals.short");
        await spend(code, 4000, OTHER);
        expect(db.holds).toHaveLength(0);
        expect(db.cards[0]!.balance).toBe(1000);
    });

    it("says why a card cannot pay", async () => {
        const { code } = await sell(5000, { expiresOn: "2020-01-01" });
        await expect(spend(code, 100)).rejects.toThrow("gift.refusals.expired");
        const { code: voucherCode } = voucher({ discount: "percent", value: 1000 });
        await expect(spend(voucherCode, 100)).rejects.toThrow("gift.refusals.isVoucher");
        await expect(spend(gift.newCode(), 100)).rejects.toThrow("gift.refusals.unknown");
        await expect(spend("NOPE", 100)).rejects.toThrow("gift.refusals.typo");
    });

    it("gives a refund back to the card it was paid with, never more than it paid", async () => {
        const { code } = await sell(5000);
        await spend(code, 3000);
        await cards.creditGiftCards(tx, ORDER, 1000, crypto.randomUUID(), actor);
        expect(db.cards[0]!.balance).toBe(3000);
        await cards.creditGiftCards(tx, ORDER, 9000, crypto.randomUUID(), actor);
        expect(db.cards[0]!.balance).toBe(5000);
    });

    it("tops up a live card, the code in hand being that card's", async () => {
        const { code } = await sell(1000);
        const answer = await cards.topUp({ moveId: crypto.randomUUID(), venueId: VENUE, cardId: db.cards[0]!.id, code, amount: 2000, method: "card" }, actor);
        expect(answer.balance).toBe(3000);
        expect(db.cards[0]!.loaded).toBe(3000);
        await expect(cards.topUp({ moveId: crypto.randomUUID(), venueId: VENUE, cardId: crypto.randomUUID(), code, amount: 2000, method: "card" }, actor)).rejects.toThrow("gift.refusals.unknown");
    });
});

describe("a voucher on a check", () => {
    beforeEach(() => {
        db.cards.length = 0; db.moves.length = 0; db.holds.length = 0;
        openCheck([{ id: "l1", unitPrice: 2000 }, { id: "l2", unitPrice: 1000 }]);
    });

    it("applies, holds its use for the check and reworks the prices", async () => {
        const { code, row } = voucher({ discount: "percent", value: 1000 });
        await cards.setVoucher(ORDER, code, actor);
        expect(db.order!.voucherId).toBe(row.id);
        expect(db.holds).toEqual([expect.objectContaining({ cardId: row.id, orderId: ORDER })]);
        expect(db.reprice).toHaveBeenCalledWith(expect.anything(), ORDER);
    });

    it("says why it cannot", async () => {
        const giftCode = gift.newCode();
        db.cards.push({ id: crypto.randomUUID(), venueId: VENUE, venueIds: [], kind: "giftCard", codeHash: hash(giftCode), last4: "x", status: "active", balance: 100, uses: 0, maxUses: 0, startsOn: null, expiresOn: null, rules: null, label: "", createdAt: new Date() });
        await expect(cards.setVoucher(ORDER, giftCode, actor)).rejects.toThrow("gift.refusals.isGiftCard");
        await expect(cards.setVoucher(ORDER, voucher({ discount: "percent", value: 1000 }, { uses: 1 }).code, actor)).rejects.toThrow("gift.refusals.usedUp");
        await expect(cards.setVoucher(ORDER, voucher({ discount: "percent", value: 1000, minSpend: 5000 }).code, actor)).rejects.toThrow("gift.refusals.minSpend");
        await expect(cards.setVoucher(ORDER, voucher({ discount: "percent", value: 1000 }, { venueIds: [OTHER] }).code, actor)).rejects.toThrow("gift.refusals.otherVenue");
        const held = voucher({ discount: "percent", value: 1000 });
        db.holds.push({ id: "h", cardId: held.row.id, orderId: OTHER, amount: 0, expiresAt: new Date(Date.now() + 60_000) });
        await expect(cards.setVoucher(ORDER, held.code, actor)).rejects.toThrow("gift.refusals.inUse");
        expect(db.order!.voucherId).toBeNull();
    });

    it("is spent with the check only when it took something off", async () => {
        const { code, row } = voucher({ discount: "percent", value: 1000 });
        await cards.setVoucher(ORDER, code, actor);
        await cards.spendVoucher(tx, { id: ORDER, venueId: VENUE, voucherId: row.id }, actor);
        expect(row.uses).toBe(0);
        expect(db.holds).toHaveLength(0);
        db.lines[0]!.promoOff = 200;
        db.lines[0]!.promoName = voucherName(row as never);
        await cards.spendVoucher(tx, { id: ORDER, venueId: VENUE, voucherId: row.id }, actor);
        expect(row.uses).toBe(1);
        expect(db.moves.at(-1)).toMatchObject({ kind: "use", orderId: ORDER });
    });

    it("a voucher put on in place of another gets the lines the first one had, not the promotions'", async () => {
        // Pricing as lib/pricing does it: a promotion keeps its line, the check's voucher takes the rest.
        db.reprice.mockImplementation(async () => {
            const card = db.cards.find((c) => c.id === db.order!.voucherId);
            for (const line of db.lines) {
                if (line.promoName === "Happy hour") continue;
                Object.assign(line, card ? { promoOff: 100, promoName: voucherName(card as never) } : { promoOff: 0, promoName: "" });
            }
        });
        db.lines[0]!.promoOff = 500; db.lines[0]!.promoName = "Happy hour";
        const first = voucher({ discount: "percent", value: 1000 });
        const second = voucher({ discount: "percent", value: 1000 });
        await cards.setVoucher(ORDER, first.code, actor);
        await expect(cards.setVoucher(ORDER, second.code, actor)).resolves.toMatchObject({ off: 100 });
        expect(db.order!.voucherId).toBe(second.row.id);
        expect(db.holds).toEqual([expect.objectContaining({ cardId: second.row.id })]);
        // Everything left taken by a promotion: refused, and the first voucher stays as it was.
        db.lines[1]!.promoOff = 500; db.lines[1]!.promoName = "Happy hour";
        await expect(cards.setVoucher(ORDER, first.code, actor)).rejects.toThrow("gift.refusals.nothingEligible");
        expect(db.order!.voucherId).toBe(second.row.id);
        expect(db.holds).toEqual([expect.objectContaining({ cardId: second.row.id })]);
        db.reprice.mockImplementation(async () => undefined);
    });

    it("comes off again with an empty code", async () => {
        const { code } = voucher({ discount: "percent", value: 1000 });
        await cards.setVoucher(ORDER, code, actor);
        await cards.setVoucher(ORDER, "", actor);
        expect(db.order!.voucherId).toBeNull();
        expect(db.holds).toHaveLength(0);
    });
});

describe("void and a new code", () => {
    beforeEach(() => {
        db.cards.length = 0; db.moves.length = 0; db.holds.length = 0; db.shift = { id: "shift-1" };
    });

    it("a new code takes over the balance; the old one stops working; asking again changes nothing", async () => {
        const { code } = await sell(4000);
        const old = db.cards[0]!;
        const next = gift.newCode();
        const made = await cards.reissue(VENUE, old.id, "Lost", next, actor);
        expect(old).toMatchObject({ status: "void", balance: 0, replacedBy: made.id });
        expect(db.cards.find((c) => c.id === made.id)).toMatchObject({ balance: 4000, codeHash: hash(next), reissuedFrom: old.id });
        expect((await cards.reissue(VENUE, old.id, "Lost", gift.newCode(), actor)).id).toBe(made.id);
        await expect(cards.spendGiftCard(tx, { code, amount: 100, paymentId: crypto.randomUUID(), orderId: ORDER, venueId: VENUE, shiftId: "s" }, actor)).rejects.toThrow("gift.refusals.void");
    });

    it("voiding writes off the balance with the reason, on the record", async () => {
        await sell(2500);
        const card = db.cards[0]!;
        await cards.voidCard(VENUE, card.id, "Fraud", actor);
        expect(card).toMatchObject({ status: "void", balance: 0, voidReason: "Fraud" });
        expect(db.moves.at(-1)).toMatchObject({ kind: "void", amount: -2500, reason: "Fraud" });
        expect(db.audit).toHaveBeenCalledWith(expect.anything(), actor, expect.objectContaining({ kind: "giftCard.void" }));
    });
});

