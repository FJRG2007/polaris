/**
 * Every input the stock screens send, validated before any work. Quantities
 * arrive in base units (unit, g or ml; model/stock-units), costs in cents per
 * one of the item's unit. Ids of what a screen creates (a purchase order, a
 * count, a movement) are made on the screen, so a retried save makes one.
 */

import { z } from "zod";
import { STOCK_UNITS } from "./stock-units";
import { REPORT_PRESETS, reportInput } from "./report-ranges";

const id = z.string().uuid();
const text = (max: number) => z.string().trim().max(max).default("");
const optionalCode = z.string().trim().max(64).nullable().default(null).transform((v) => v || null);
/** A stored quantity: base units, at most a thousand tonnes. */
const quantity = z.number().finite().min(0).max(1e9);
const signedQuantity = z.number().finite().min(-1e9).max(1e9);
const cents = z.number().int().min(0).max(100_000_000);

export const venueOnly = z.object({ venueId: id.nullable().default(null) });

export const itemQuery = z.object({
    venueId: id.nullable().default(null),
    q: z.string().trim().max(80).default(""),
    category: z.string().trim().max(60).default(""),
    /** Only what is at or under its threshold. */
    low: z.boolean().default(false),
    take: z.number().int().min(1).max(200).default(100),
    /** The page after this item (the last one the caller has), in name order. */
    after: id.nullable().default(null)
});
export type ItemQuery = z.infer<typeof itemQuery>;

export const itemInput = z.object({
    id: id.nullable(),
    name: z.string().trim().min(1).max(120),
    unit: z.enum(STOCK_UNITS),
    sku: optionalCode,
    barcode: optionalCode,
    cost: cents,
    category: text(60),
    productId: id.nullable().default(null),
    supplierId: id.nullable().default(null),
    /** This venue's threshold and par level, base units; null: none. */
    venueId: id.nullable().default(null),
    low: quantity.nullable().default(null),
    par: quantity.nullable().default(null)
});
export type ItemInput = z.infer<typeof itemInput>;

export const idOnly = z.object({ id });

export const movementInput = z.object({
    /** Made by the screen: a retry records once. */
    id,
    venueId: id,
    itemId: id,
    kind: z.enum(["waste", "adjust", "purchase"]),
    /** Base units, signed for an adjustment, positive otherwise. */
    quantity: signedQuantity,
    reason: text(120),
    /** A purchase received outside an order: its price per unit, which moves the average cost. */
    unitCost: cents.nullable().default(null)
}).refine((m) => m.quantity !== 0, { path: ["quantity"] })
    .refine((m) => m.kind === "adjust" || m.quantity > 0, { path: ["quantity"] })
    .refine((m) => m.kind !== "waste" || m.reason.length > 0, { path: ["reason"] });
export type MovementInput = z.infer<typeof movementInput>;

export const movementQuery = z.object({
    venueId: id.nullable().default(null),
    itemId: id.nullable().default(null),
    kind: z.enum(["sale", "waste", "purchase", "adjust", "count", ""]).default(""),
    /** Older than this movement (paging back). */
    before: z.string().datetime().nullable().default(null),
    take: z.number().int().min(1).max(200).default(50)
});
export type MovementQuery = z.infer<typeof movementQuery>;

export const recipeRowInput = z.object({
    itemId: id,
    /** Base units per one sold. */
    quantity: quantity.refine((q) => q > 0),
    unit: z.enum(STOCK_UNITS)
});

export const recipeInput = z.object({
    productId: id,
    /** "" for the product itself, or one of its options' id. */
    optionId: z.string().max(40).default(""),
    rows: z.array(recipeRowInput).max(60)
}).refine((r) => new Set(r.rows.map((x) => x.itemId)).size === r.rows.length, { path: ["rows"] });
export type RecipeInput = z.infer<typeof recipeInput>;

export const productOnly = z.object({ productId: id, venueId: id.nullable().default(null) });

export const autoSoldOutInput = z.object({ venueId: id, on: z.boolean() });

export const supplierInput = z.object({
    id: id.nullable(),
    name: z.string().trim().min(1).max(120),
    taxId: text(32),
    contact: text(120),
    email: z.string().trim().max(160).default("").refine((v) => v === "" || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)),
    phone: text(40),
    leadDays: z.number().int().min(0).max(365).default(0),
    note: text(500)
});
export type SupplierInput = z.infer<typeof supplierInput>;

export const supplierQuery = z.object({ q: z.string().trim().max(80).default(""), take: z.number().int().min(1).max(200).default(200) });

export const purchaseLineInput = z.object({
    itemId: id,
    quantity: quantity.refine((q) => q > 0),
    unitCost: cents
});

export const purchaseInput = z.object({
    /** Made by the screen. */
    id,
    venueId: id,
    supplierId: id,
    note: text(500),
    lines: z.array(purchaseLineInput).min(1).max(300),
    /** The version the screen showed; absent for a new order. */
    version: z.number().int().min(0).optional()
}).refine((p) => new Set(p.lines.map((l) => l.itemId)).size === p.lines.length, { path: ["lines"] });
export type PurchaseInput = z.infer<typeof purchaseInput>;

export const purchaseQuery = z.object({
    venueId: id.nullable().default(null),
    status: z.enum(["open", "all", "draft", "sent", "partial", "received", "canceled"]).default("open"),
    take: z.number().int().min(1).max(200).default(50)
});

export const purchaseStatusInput = z.object({ id, status: z.enum(["sent", "canceled"]), version: z.number().int().min(0) });

export const receiveInput = z.object({
    id,
    /** Made by the screen per delivery: a retried receive records once. */
    deliveryId: id,
    lines: z.array(z.object({ lineId: id, quantity: quantity, unitCost: cents })).min(1).max(300),
    version: z.number().int().min(0)
});
export type ReceiveInput = z.infer<typeof receiveInput>;

export const suggestInput = z.object({
    venueId: id,
    /** The new orders' ids, one per supplier, made by the screen. */
    ids: z.array(id).min(1).max(100)
});

export const countStartInput = z.object({ id, venueId: id, category: text(60) });

export const countQuery = z.object({
    id,
    q: z.string().trim().max(80).default(""),
    /** Only what is still to count. */
    pending: z.boolean().default(false),
    take: z.number().int().min(1).max(200).default(100)
});

export const countEntryInput = z.object({
    id,
    itemId: id,
    /** Base units counted; null clears it. */
    counted: quantity.nullable()
});

export const countCodeInput = z.object({ id, code: z.string().trim().min(1).max(64) });

export const stockReportInput = reportInput;
export const STOCK_REPORT_PRESETS = REPORT_PRESETS;

export const importRowInput = z.object({
    name: z.string().trim().min(1).max(120),
    unit: z.enum(STOCK_UNITS),
    sku: optionalCode,
    barcode: optionalCode,
    cost: cents,
    category: text(60),
    low: quantity.nullable(),
    par: quantity.nullable(),
    onHand: quantity.nullable()
});
export const stockImportInput = z.object({ venueId: id, rows: z.array(importRowInput).min(1).max(5000) });
export type StockImportRow = z.infer<typeof importRowInput>;
