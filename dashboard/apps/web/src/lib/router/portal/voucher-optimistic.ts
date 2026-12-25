/**
 * What a bulk action on codes will look like, drawn before the server answers.
 * The changes are an overlay on the rows read, so a refusal drops the overlay and
 * the rows are as they were. Pure.
 */

import type { VoucherBulk } from "./schema";
import type { VoucherView } from "./service";

/** An action on codes, without which codes and which network. */
export type VoucherOp = VoucherBulk extends infer One
    ? One extends VoucherBulk
        ? Omit<One, "r" | "n" | "ids">
        : never
    : never;

/** By id: what changes on that row, or null when the row goes. */
export type VoucherPatch = ReadonlyMap<string, Partial<VoucherView> | null>;

export function optimisticPatch(
    rows: readonly VoucherView[],
    op: VoucherOp,
    now: Date
): VoucherPatch {
    return new Map(rows.map((row) => [row.id, change(row, op, now)] as const));
}

function change(row: VoucherView, op: VoucherOp, now: Date): Partial<VoucherView> | null {
    switch (op.op) {
        case "delete":
            return null;
        case "revoke":
            return { status: "revoked", online: row.online === null ? null : 0 };
        case "extend": {
            if (row.status === "revoked") return {};
            const end = Math.max(new Date(row.expiresAt).getTime(), now.getTime());
            return { expiresAt: new Date(end + op.days * 86_400_000).toISOString() };
        }
        case "note":
            return { label: op.label };
        case "assign":
            return { assignedName: op.assignedName, assignedContact: op.assignedContact };
        case "edit":
            return {
                label: op.label,
                assignedName: op.assignedName,
                assignedContact: op.assignedContact
            };
    }
}

export function applyPatch(rows: VoucherView[], patch: VoucherPatch): VoucherView[] {
    if (patch.size === 0) return rows;
    return rows.flatMap((row) => {
        const next = patch.get(row.id);
        if (next === null) return [];
        return [next ? { ...row, ...next } : row];
    });
}
