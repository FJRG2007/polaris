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
    /** A code made for later cannot be entered before this; absent or null can be entered at once. */
    readonly startsAt?: Date | null;
    readonly expiresAt: Date;
    readonly firstUsedAt: Date | null;
    readonly revokedAt: Date | null;
    /** A time or data limit was reached. */
    readonly spentAt?: Date | null;
}

/**
 * - scheduled: made for a later start, not yet enterable;
 * - unused: never entered, can still be;
 * - used: entered at least once and still inside its validity;
 * - spent: its time or data ran out;
 * - expired: its validity ran out, used or not;
 * - revoked: staff took it back, whatever else is true.
 */
export type VoucherStatus = "scheduled" | "unused" | "used" | "spent" | "expired" | "revoked";

export function voucherStatus(row: VoucherRow, now: Date): VoucherStatus {
    if (row.revokedAt) return "revoked";
    if (row.expiresAt.getTime() <= now.getTime()) return "expired";
    if (row.spentAt) return "spent";
    if (row.startsAt && row.startsAt.getTime() > now.getTime()) return "scheduled";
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
    readonly devices: number;
    readonly startsAt: Date | null;
    readonly expiresAt: Date;
    readonly sourceRef: string | null;
    readonly assignedName: string | null;
    readonly assignedContact: string | null;
}

/** The rows of a batch: distinct codes, one expiry. `make` is injected so a test picks the codes. */
export function voucherBatch(
    batch: VoucherBatch,
    now: Date,
    make: () => string = newCode
): NewVoucher[] {
    const codes = new Set<string>();
    while (codes.size < batch.count) codes.add(make());
    // Validity counts from the start when there is a later one, so "7 days" is 7 days of use.
    const later = batch.startsAt ? new Date(batch.startsAt) : null;
    const startsAt = later && later.getTime() > now.getTime() ? later : null;
    const expiresAt = new Date((startsAt ?? now).getTime() + batch.validDays * 86_400_000);
    return [...codes].map((code) => ({
        routerId: batch.r,
        networkId: batch.n,
        code,
        label: batch.label,
        limitMinutes: batch.limitMinutes,
        limitMegabytes: batch.limitMegabytes,
        devices: batch.devices,
        startsAt,
        expiresAt,
        sourceRef: null,
        assignedName: batch.assignedName || null,
        assignedContact: batch.assignedContact || null
    }));
}

/** A span another source lists: a code is made for exactly it. */
export interface TimeSlot {
    readonly id: string;
    readonly label: string;
    readonly start: string;
    readonly end: string;
}

/**
 * One code per slot that has not ended, valid from its start to its end. `source`
 * names where it came from, so asking again makes only the slots not yet made.
 */
export function slotVouchers(
    ref: { r: string; n: string },
    source: string,
    slots: readonly TimeSlot[],
    made: ReadonlySet<string>,
    now: Date,
    make: () => string = newCode
): NewVoucher[] {
    const codes = new Set<string>();
    const out: NewVoucher[] = [];
    for (const slot of slots) {
        const sourceRef = `${source}:${slot.id}`;
        const startsAt = new Date(slot.start);
        const expiresAt = new Date(slot.end);
        if (made.has(sourceRef) || !(expiresAt.getTime() > now.getTime())) continue;
        if (!(startsAt.getTime() < expiresAt.getTime())) continue;
        let code = make();
        while (codes.has(code)) code = make();
        codes.add(code);
        out.push({
            routerId: ref.r,
            networkId: ref.n,
            code,
            label: slot.label.slice(0, 40),
            limitMinutes: null,
            limitMegabytes: null,
            devices: 1,
            startsAt: startsAt.getTime() > now.getTime() ? startsAt : null,
            expiresAt,
            sourceRef,
            assignedName: null,
            assignedContact: null
        });
    }
    return out;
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
