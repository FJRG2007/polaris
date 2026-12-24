/**
 * Whether voiding a check asks a manager's PIN, decided the same way on every
 * screen that voids - the table's check and the delivery board alike - and by
 * the server (lib/approval `voidApprover`, lib/orders `voidOrder`): only when
 * the kitchen already has something of it ("fired") and the venue keeps its
 * void approval on. A signed-in manager is the approval and types nothing.
 *
 * Pure.
 */

import { SET_STATUS } from "./set-menus";

interface LineState {
    readonly status: string;
    readonly sentAt?: string | Date | null;
}

/** The lines the kitchen already has: a set menu's own line once its dishes are under way, any other line once sent. */
export function firedLines<T extends LineState>(lines: readonly T[]): T[] {
    return lines.filter((l) => l.status !== "void" && (l.status === SET_STATUS ? l.sentAt != null : l.status !== "pending"));
}

/**
 * Whether the void asks for a PIN on this screen. `voidApproval` undefined
 * (a copy read before the setting existed) asks, as every venue did then.
 */
export function voidAsksPin(input: { readonly voidApproval: boolean | undefined; readonly fired: boolean; readonly manager: boolean }): boolean {
    return input.fired && input.voidApproval !== false && !input.manager;
}

/** Whether the void needs a reason at all: only for what the kitchen already has. */
export function voidNeedsReason(fired: boolean): boolean {
    return fired;
}
