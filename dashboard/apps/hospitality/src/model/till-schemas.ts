/**
 * Inputs of the kitchen display, discounts, payments and the till. Ids of
 * payments and cash movements are made by the device, so a retry stores one.
 */

import { z } from "zod";
import { TENDER_METHOD } from "./tenders";

const id = z.string().uuid();
const cents = z.number().int().min(0).max(100_000_000);

export const kitchenInput = z.object({
    venueId: id,
    station: z.string().trim().min(1).max(40).nullable().default(null)
});

/** A screen's own load: the venue it used last (null: none yet), resolved on the server. */
export const kitchenScreenInput = kitchenInput.extend({ venueId: id.nullable() });

export const tillScreenInput = z.object({ venueId: id.nullable() });

export const markInput = z.object({ lineIds: z.array(id).min(1).max(200), ready: z.boolean() });

export const discountInput = z.object({
    orderId: id,
    /** The order version the device showed; a change on a stale view is refused. */
    version: z.number().int().min(0).optional(),
    lineId: id.nullable().default(null),
    discount: z
        .object({
            kind: z.enum(["percent", "amount"]),
            /** Basis points for percent (up to 100 %), cents for amount. */
            value: z.number().int().min(1).max(100_000_000),
            /** Why: every discount and every comp says so, for the audit and the Z. */
            reason: z.string().trim().min(1).max(80)
        })
        .refine((d) => d.kind !== "percent" || d.value <= 10_000, { path: ["value"] })
        .nullable(),
    /** A senior PIN, when the discount is more than the waiters may give alone. */
    pin: z
        .string()
        .trim()
        .regex(/^\d{4,8}$/)
        .optional()
});
export type DiscountInput = z.infer<typeof discountInput>;

export const PAYMENT_METHODS = ["cash", "card", "bizum", "other", "account", "giftCard"] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

/** The message key a stored method is shown with; anything unknown reads as "other". */
export function methodKey(method: string): PaymentMethod {
    return (PAYMENT_METHODS as readonly string[]).includes(method)
        ? (method as PaymentMethod)
        : "other";
}

/** Bizum is a Spanish service: offered on a venue in Spain, or one whose country was never set. */
export function offersBizum(country: string | undefined): boolean {
    if (!country) return true;
    return country.toUpperCase().startsWith("ES");
}

/** A built-in method, or one of the venue's own tenders (`tender:<id>`, checked against the venue on the server). */
const anyMethod = z.union([
    z.enum(PAYMENT_METHODS),
    z
        .string()
        .regex(TENDER_METHOD)
        .transform((m) => m.toLowerCase())
]);

export const payInput = z.object({
    orderId: id,
    payments: z
        .array(
            z
                .object({
                    id,
                    method: anyMethod,
                    /** 0 only to close a check with nothing left to pay (all of it given away): no tip, change, items or tab. */
                    amount: cents,
                    tip: cents.default(0),
                    /** Cash (or a tender that gives change) handed over; 0 for card. Never less than what it pays. */
                    tendered: cents.default(0),
                    /** The lines it covers, when the bill is split by item. */
                    lineIds: z.array(id).max(200).default([]),
                    /** The tab it is charged to: set exactly when the method is "account". */
                    accountId: id.nullable().default(null),
                    /** The gift card it is paid with: set exactly when the method is "giftCard" (lib/gift-cards). */
                    giftCode: z.string().trim().min(1).max(40).nullish()
                })
                .refine(
                    (p) =>
                        p.tendered === 0 ||
                        ((p.method === "cash" || p.method.startsWith("tender:")) &&
                            p.tendered >= p.amount + p.tip),
                    { path: ["tendered"] }
                )
                .refine((p) => (p.method === "account") === (p.accountId !== null), {
                    path: ["accountId"]
                })
                .refine((p) => p.method !== "account" || (p.tip === 0 && p.tendered === 0), {
                    path: ["tip"]
                })
                .refine((p) => (p.method === "giftCard") === Boolean(p.giftCode), {
                    path: ["giftCode"]
                })
                .refine((p) => p.method !== "giftCard" || (p.amount > 0 && p.tendered === 0), {
                    path: ["amount"]
                })
                .refine(
                    (p) =>
                        p.amount > 0 ||
                        (p.tip === 0 &&
                            p.tendered === 0 &&
                            p.lineIds.length === 0 &&
                            p.method !== "account"),
                    { path: ["amount"] }
                )
        )
        .min(1)
        .max(20)
});
export type PayInput = z.infer<typeof payInput>;

export const orderOnly = z.object({ orderId: id });

export const shiftOpenInput = z.object({ venueId: id, float: cents });

/** Counted at the close: the drawer's cash, and what each other way to pay shows (a card terminal's batch), when counted. */
export const shiftCloseInput = z.object({
    venueId: id,
    counted: cents,
    methods: z
        .record(
            z.string().trim().min(1).max(60),
            z.number().int().min(-100_000_000).max(100_000_000)
        )
        .refine((m) => Object.keys(m).length <= 20)
        .default({}),
    // A manager's PIN, when the Z is closed from the till rather than a manager's own session.
    pin: z
        .string()
        .trim()
        .regex(/^\d{4,8}$/)
        .optional()
});
export const shiftOnly = z.object({ shiftId: id });

/** A page of a venue's past Z reports: `before` is the last Z number already shown. */
export const closedShiftsInput = z.object({
    venueId: id,
    before: z.number().int().positive().max(2_147_483_647).optional()
});

export const accountInput = z.object({
    id,
    venueId: id,
    name: z.string().trim().min(1).max(120),
    phone: z.string().trim().max(40).default(""),
    note: z.string().trim().max(500).default(""),
    limit: cents.default(0),
    /** True closes it; refused while it owes anything. */
    closed: z.boolean().default(false)
});
export type AccountInput = z.infer<typeof accountInput>;

export const settleInput = z.object({
    id,
    accountId: id,
    method: z.enum(["cash", "card", "bizum"]),
    amount: cents.min(1)
});
export type SettleInput = z.infer<typeof settleInput>;

export const cashMoveInput = z.object({
    id,
    venueId: id,
    // A drop: notes taken to the safe, so the drawer does not hold too much.
    kind: z.enum(["in", "out", "drop"]),
    amount: cents.min(1),
    reason: z.string().trim().max(120).default(""),
    /** When the till recorded it (ms): only a move sent at once opens the drawer, never one replayed later. */
    madeAt: z.number().int().positive().optional()
});
export type CashMoveInput = z.infer<typeof cashMoveInput>;

/**
 * Opening the drawer with nothing sold ("no sale"): change for a customer, a
 * note checked. Always with a reason, kept in the audit log; the id is the
 * till's, so a retry opens it once.
 */
export const noSaleInput = z.object({
    id,
    venueId: id,
    reason: z.string().trim().min(1).max(120)
});
export type NoSaleInput = z.infer<typeof noSaleInput>;

const approvalReason = z.string().trim().min(1).max(120);
const approvalPin = z
    .string()
    .trim()
    .regex(/^\d{4,8}$/)
    .optional();
/** When a device with no network took the step; the server confirms the approval when it arrives. */
const offlineAt = z.number().int().positive().optional();

/**
 * Money given back on a paid check, by amount or by the lines it covers. The
 * id is the device's, so a retry gives back once. Always a reason and a
 * manager (signed in, or a PIN on this device).
 */
export const refundInput = z
    .object({
        id,
        orderId: id,
        method: anyMethod,
        /** The tab it comes off: set exactly when the method is "account". */
        accountId: id.nullable().default(null),
        /** What is given back of the sale; 0 when only the tip goes back. */
        amount: cents,
        /** The tip given back with it, never more than was tipped that way. */
        tip: cents.default(0),
        lineIds: z.array(id).max(200).default([]),
        reason: approvalReason,
        /** What the reason picked does not say; kept in the audit trail with it. */
        note: z.string().trim().max(200).default(""),
        pin: approvalPin,
        offlineAt
    })
    .refine((r) => (r.method === "account") === (r.accountId !== null), { path: ["accountId"] })
    .refine((r) => r.amount + r.tip > 0, { path: ["amount"] })
    .refine((r) => r.lineIds.length === 0 || r.amount > 0, { path: ["lineIds"] });
export type RefundInput = z.infer<typeof refundInput>;

/** A paid check opened again: its money given back, its lines on a new check (`newOrderId`, the device's). */
export const reopenInput = z.object({
    orderId: id,
    newOrderId: id,
    reason: approvalReason,
    note: z.string().trim().max(200).default(""),
    pin: approvalPin,
    offlineAt
});
export type ReopenInput = z.infer<typeof reopenInput>;

/** What a correction adds to its reason: optional, kept in the audit trail with it. */
const correctionNote = z.string().trim().max(200).default("");

/**
 * A payment on a check still open taken back (the wrong table, the wrong way
 * to pay): `id` is the device's, so a retry voids once.
 */
export const voidPaymentInput = z.object({
    id,
    paymentId: id,
    reason: approvalReason,
    note: correctionNote,
    pin: approvalPin
});
export type VoidPaymentInput = z.infer<typeof voidPaymentInput>;

/** A bill already asked for, back to an open check. */
export const reopenBillInput = z.object({
    orderId: id,
    version: z.number().int().min(0).optional(),
    reason: approvalReason,
    note: correctionNote,
    pin: approvalPin
});
export type ReopenBillInput = z.infer<typeof reopenBillInput>;

/** A table that left without paying (or paying part): what is left is written off. */
export const walkOutInput = z.object({
    orderId: id,
    version: z.number().int().min(0).optional(),
    reason: approvalReason,
    pin: approvalPin
});
export type WalkOutInput = z.infer<typeof walkOutInput>;
