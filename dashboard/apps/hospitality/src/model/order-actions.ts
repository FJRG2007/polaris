/**
 * The order screen's action bar (Back, Discount, Split, Remove, Remove all,
 * Duplicate, Notes, Bill, Send, Charge): which of them can be used right now,
 * and what "Remove" and "Remove all" do on what is chosen. One pure function,
 * so the bar, its tests and the keyboard all read the same answer.
 *
 * A line is chosen by tapping it on the check. A line not sent yet (a draft of
 * this round) is only on this screen; a saved one is on the check, and once
 * the kitchen has it, taking it off is a void: it goes through the approval
 * and the log, never straight off.
 */

export const ORDER_ACTIONS = ["back", "discount", "split", "remove", "removeAll", "duplicate", "notes", "bill", "send", "charge"] as const;
export type OrderAction = (typeof ORDER_ACTIONS)[number];

/** The line chosen on the check, as the bar needs it. */
export type ChosenLine =
    | {
          readonly kind: "draft";
          /** A set menu: its dishes and notes are chosen in its own dialog. */
          readonly setMenu: boolean;
      }
    | {
          readonly kind: "line";
          readonly status: string;
          /** A set menu or buffet line (its dishes hang from it). */
          readonly setMenu: boolean;
          /** Not fired yet: nothing reached a station. */
          readonly unsent: boolean;
          /** Still sold here, so a copy can go on the round. */
          readonly onMenu: boolean;
      };

export interface OrderActionState {
    /** The check exists on the server (it has been sent once). */
    readonly hasOrder: boolean;
    /** Lines of this round not sent yet. */
    readonly drafts: number;
    /** What is still to pay, in cents. */
    readonly left: number;
    /** Paid already, in cents: a check with money on it is never voided from here. */
    readonly paid: number;
    /** Something on the check would fire on Send. */
    readonly firesSomething: boolean;
    readonly sending: boolean;
    readonly chosen: ChosenLine | null;
    /** Something on the check reached a station: its whole-check note went out with it and stays as sent. */
    readonly checkSent?: boolean;
}

export type OrderActionAvailability = Readonly<Record<OrderAction, boolean>>;

/** What "Remove all" does now: drop this round, close an untouched check, void a fired one, or nothing. */
export type RemoveAllKind = "drafts" | "close" | "void" | null;

/** What "Remove" does to the chosen line: drop the draft, take an unsent line off, or void a sent one. */
export type RemoveKind = "draft" | "unsent" | "void" | null;

export function removeKind(chosen: ChosenLine | null): RemoveKind {
    if (!chosen) return null;
    if (chosen.kind === "draft") return "draft";
    if (chosen.status === "void") return null;
    return chosen.unsent ? "unsent" : "void";
}

/** The Remove button's word: a line the kitchen already has is voided, anything else is only taken off. */
export function removeLabel(kind: RemoveKind): "remove" | "void" {
    return kind === "void" ? "void" : "remove";
}

/**
 * "Remove all": the round not sent yet goes first (it is only on this screen);
 * with no round, a check nothing was fired or paid on closes, one the kitchen
 * has is voided through the approval; a check with money on it is not.
 */
export function removeAllKind(state: Pick<OrderActionState, "drafts" | "hasOrder" | "paid">, untouched: boolean): RemoveAllKind {
    if (state.drafts > 0) return "drafts";
    if (!state.hasOrder || state.paid > 0) return null;
    return untouched ? "close" : "void";
}

export function orderActions(state: OrderActionState, untouched = false): OrderActionAvailability {
    const { chosen } = state;
    const nothingToSend = state.drafts === 0 && !state.firesSomething;
    const settled = state.hasOrder && state.drafts === 0;
    return {
        back: true,
        discount: state.hasOrder && state.left > 0 && chosen?.kind !== "draft",
        split: settled && state.left > 0,
        remove: removeKind(chosen) !== null,
        removeAll: removeAllKind(state, untouched) !== null,
        duplicate: chosen !== null && (chosen.kind === "draft" ? !chosen.setMenu : chosen.status !== "void" && !chosen.setMenu && chosen.onMenu),
        // A draft chosen: its own note; nothing chosen: the note on the whole check, until the check is sent.
        notes: chosen === null ? !state.checkSent : chosen.kind === "draft",
        bill: settled,
        send: !state.sending && !nothingToSend,
        // With a new round on screen, Charge sends it first and then opens the payment.
        charge: state.drafts > 0 ? !state.sending : settled
    };
}

/** Why an action is off, as an `orderActions.*` message key; "empty" is a check with nothing on it. */
export type BlockedReason = "needsOrder" | "sendFirst" | "nothingDue" | "chooseLine" | "cannotCopy" | "notesUnsent" | "noteSent" | "paidAlready" | "nothingToSend" | "empty";

/** The reason the bar gives for an action that is off; null when it can be used. */
export function blockedReason(action: OrderAction, state: OrderActionState, untouched = false): BlockedReason | null {
    if (orderActions(state, untouched)[action]) return null;
    const needsSettled = (): BlockedReason => (!state.hasOrder ? "needsOrder" : "sendFirst");
    switch (action) {
        case "discount":
            return !state.hasOrder ? "needsOrder" : state.chosen?.kind === "draft" ? "sendFirst" : "nothingDue";
        case "split":
            return state.hasOrder && state.drafts === 0 ? "nothingDue" : needsSettled();
        case "bill":
            return needsSettled();
        case "charge":
            return state.drafts > 0 ? "sendFirst" : needsSettled();
        case "remove":
            return "chooseLine";
        case "duplicate":
            return state.chosen ? "cannotCopy" : "chooseLine";
        case "notes":
            return state.chosen === null && state.checkSent ? "noteSent" : "notesUnsent";
        case "removeAll":
            return state.paid > 0 ? "paidAlready" : "empty";
        case "send":
            return "nothingToSend";
        default:
            return null;
    }
}
