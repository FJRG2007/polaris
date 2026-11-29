/**
 * How much a discount may take off before someone senior signs it, per role.
 *
 * A venue sets a cap (a share of what is discounted, in basis points) for
 * waiters, bar staff and cashiers. Whoever is on the screen gives up to the
 * waiters' cap alone - a shared device does not know who is holding it. Above
 * that, someone with a PIN whose role allows that much types it on the same
 * screen; a manager allows any amount. A venue that never set caps keeps them
 * at zero: every discount needs a manager, as before caps existed.
 *
 * Pure, shared by the server (which decides) and the screen (which asks for
 * the PIN only when it will be needed).
 */

import { z } from "zod";
import type { Discount } from "./pricing";

/** Roles a staff PIN can carry. Only a manager approves voids, refunds and walk-outs. */
export const PIN_ROLES = ["manager", "cashier", "waiter", "bar"] as const;
export type PinRole = (typeof PIN_ROLES)[number];

/** Roles with a cap of their own; a manager has none. */
export const LIMIT_ROLES = ["waiter", "bar", "cashier"] as const;
export type LimitRole = (typeof LIMIT_ROLES)[number];

export type DiscountLimits = Readonly<Record<LimitRole, number>>;

export const NO_LIMITS: DiscountLimits = { waiter: 0, bar: 0, cashier: 0 };

const bp = z.number().int().min(0).max(10_000);
export const limitsSchema = z.object({ waiter: bp, bar: bp, cashier: bp });

/** A stored caps column read total: anything missing or unreadable is zero. */
export function readLimits(raw: unknown): DiscountLimits {
    const row = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    return Object.fromEntries(LIMIT_ROLES.map((role) => [role, bp.safeParse(row[role]).success ? (row[role] as number) : 0])) as DiscountLimits;
}

/**
 * The share of `base` a discount takes, in basis points: a percent is itself,
 * an amount is measured against what it comes off (rounded up, so a cap is
 * never passed by a cent). Nothing to discount: the whole of it.
 */
export function discountShare(discount: Pick<Discount, "kind" | "value">, base: number): number {
    if (discount.kind === "percent") return Math.min(Math.max(Math.round(discount.value), 0), 10_000);
    if (base <= 0) return 10_000;
    return Math.min(10_000, Math.ceil((Math.max(discount.value, 0) * 10_000) / base));
}

/** Whether someone of `role` may give a discount of `share` with no one else's say-so. */
export function mayGive(role: PinRole, share: number, limits: DiscountLimits): boolean {
    return role === "manager" || share <= limits[role];
}
