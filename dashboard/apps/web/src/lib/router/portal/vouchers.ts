/**
 * Vouchers: how a code is made, what state it is in, and the rate limits on
 * guessing one. Pure, so the lifecycle is asserted without a database or a router.
 */

import { randomInt } from "node:crypto";
import { CODE_ALPHABET, CODE_LENGTH, type VoucherBatch } from "./schema";

export function newCode(): string {
    let code = "";
    for (let index = 0; index < CODE_LENGTH; index += 1)
        code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
    return code;
}

export interface VoucherRow {
    readonly expiresAt: Date;
    readonly firstUsedAt: Date | null;
    readonly revokedAt: Date | null;
}

/**
 * - unused: never entered, can still be;
 * - used: entered at least once and still inside its validity;
 * - expired: its validity ran out, used or not;
 * - revoked: staff took it back, whatever else is true.
 */
export type VoucherStatus = "unused" | "used" | "expired" | "revoked";

export function voucherStatus(row: VoucherRow, now: Date): VoucherStatus {
    if (row.revokedAt) return "revoked";
    if (row.expiresAt.getTime() <= now.getTime()) return "expired";
    return row.firstUsedAt ? "used" : "unused";
}

/** Whether the code may still be entered at the portal. */
export function redeemable(row: VoucherRow, now: Date): boolean {
    const status = voucherStatus(row, now);
    return status === "unused" || status === "used";
}

export interface NewVoucher {
    readonly routerId: string;
    readonly networkId: string;
    readonly code: string;
    readonly label: string;
    readonly limitMinutes: number | null;
    readonly limitMegabytes: number | null;
    readonly expiresAt: Date;
}

/** The rows of a batch: distinct codes, one expiry. `make` is injected so a test picks the codes. */
export function voucherBatch(
    batch: VoucherBatch,
    now: Date,
    make: () => string = newCode
): NewVoucher[] {
    const codes = new Set<string>();
    while (codes.size < batch.count) codes.add(make());
    const expiresAt = new Date(now.getTime() + batch.validDays * 86_400_000);
    return [...codes].map((code) => ({
        routerId: batch.r,
        networkId: batch.n,
        code,
        label: batch.label,
        limitMinutes: batch.limitMinutes,
        limitMegabytes: batch.limitMegabytes,
        expiresAt
    }));
}

export interface PortalLimit {
    readonly key: string;
    readonly limit: number;
    readonly windowMs: number;
}

const TEN_MINUTES = 600_000;

/**
 * What one attempt at the portal counts against: the guest's address first, then
 * the network as a whole, so many addresses cannot add up to a guess of every code.
 * A code is 50 bits; these keep a sweep of the space out of reach, and a wrong
 * guess costs a few seconds of a real guest's patience at most.
 */
export function attemptLimits(
    action: "voucher" | "register" | "account",
    source: string,
    ref: { r: string; n: string }
): PortalLimit[] {
    // Typing a password takes more tries than a form of a name and a contact; each
    // account has its own count too (`account-sign-in.ts`).
    const perAddress = action === "voucher" ? 8 : action === "account" ? 10 : 6;
    const perNetwork = action === "voucher" ? 120 : 300;
    return [
        { key: `portal:${action}:ip:${source}`, limit: perAddress, windowMs: TEN_MINUTES },
        { key: `portal:${action}:net:${ref.r}:${ref.n}`, limit: perNetwork, windowMs: TEN_MINUTES }
    ];
}
