"use server";

/**
 * Finance's server actions for the third round: pending payments, payment
 * groups, installment providers and plans, contacts' payment methods, an
 * account's running balance and the bank's balances, flagged and split
 * movements, notes linked to a movement, and a recurring movement's weekend
 * and pass-through options. Every input is parsed against its schema first;
 * the server re-checks the caller's permissions and shelf on every call.
 */

import * as schema from "../model/schemas";
import * as balances from "../lib/balances";
import * as payments from "../lib/payments";
import type * as views from "../model/views";
import * as extras from "../lib/movement-extras";
import { setRecurringOptions } from "../lib/subscriptions";
import { invalid, outcome, type Outcome } from "../lib/outcome";

export async function readPaymentsAction(): Promise<Outcome<{ payments: views.PaymentsView }>> {
    return outcome("finance.view", async (actor) => ({ payments: await payments.readPayments(actor) }));
}

export async function savePendingAction(raw: unknown): Promise<Outcome<object>> {
    const input = schema.pendingInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.manage", async (actor) => (await payments.savePending(actor, input.data), {}));
}

export async function addPendingStepAction(raw: unknown): Promise<Outcome<object>> {
    const input = schema.pendingStepInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.manage", async (actor) => (await payments.addPendingStep(actor, input.data), {}));
}

export async function removePendingStepAction(raw: unknown): Promise<Outcome<object>> {
    const input = schema.removeInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.manage", async (actor) => (await payments.removePendingStep(actor, input.data.id), {}));
}

export async function setPendingStatusAction(raw: unknown): Promise<Outcome<object>> {
    const input = schema.pendingStatusInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.manage", async (actor) => (await payments.setPendingStatus(actor, input.data.id, input.data.status), {}));
}

export async function settleCandidatesAction(raw: unknown): Promise<Outcome<{ candidates: views.SettleCandidateView[] }>> {
    const input = schema.pendingCandidatesInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.manage", async (actor) => ({ candidates: await payments.settleCandidates(actor, input.data.pendingId) }));
}

export async function saveGroupAction(raw: unknown): Promise<Outcome<object>> {
    const input = schema.paymentGroupInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.manage", async (actor) => (await payments.saveGroup(actor, input.data), {}));
}

export async function saveProviderAction(raw: unknown): Promise<Outcome<object>> {
    const input = schema.providerInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.manage", async (actor) => (await payments.saveProvider(actor, input.data), {}));
}

export async function savePlanAction(raw: unknown): Promise<Outcome<object>> {
    const input = schema.installmentPlanInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.manage", async (actor) => (await payments.savePlan(actor, input.data), {}));
}

export async function payInstallmentAction(raw: unknown): Promise<Outcome<object>> {
    const input = schema.removeInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.manage", async (actor) => (await payments.payInstallment(actor, input.data.id), {}));
}

export async function saveContactMethodAction(raw: unknown): Promise<Outcome<{ linked: number }>> {
    const input = schema.contactMethodInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.manage", async (actor) => ({ linked: await payments.saveContactMethod(actor, input.data) }));
}

export async function removePaymentItemAction(raw: unknown): Promise<Outcome<object>> {
    const input = schema.paymentRemoveInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.manage", async (actor) => (await payments.removePaymentItem(actor, input.data.kind, input.data.id), {}));
}

export async function readBalanceHistoryAction(raw: unknown): Promise<Outcome<{ history: views.BalanceHistoryView }>> {
    const input = schema.balanceHistoryInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.view", async (actor) => ({ history: await balances.readBalanceHistory(actor, input.data.accountId) }));
}

export async function addSnapshotAction(raw: unknown): Promise<Outcome<object>> {
    const input = schema.snapshotInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.manage", async (actor) => (await balances.addSnapshot(actor, input.data), {}));
}

export async function adjustToSnapshotAction(raw: unknown): Promise<Outcome<object>> {
    const input = schema.adjustInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.manage", async (actor) => (await balances.adjustToSnapshot(actor, input.data.snapshotId), {}));
}

export async function setFlagAction(raw: unknown): Promise<Outcome<object>> {
    const input = schema.flagInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.manage", async (actor) => (await extras.setFlag(actor, input.data), {}));
}

export async function splitMovementAction(raw: unknown): Promise<Outcome<object>> {
    const input = schema.splitInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.manage", async (actor) => (await extras.splitMovement(actor, input.data), {}));
}

export async function unsplitMovementAction(raw: unknown): Promise<Outcome<object>> {
    const input = schema.movementIdInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.manage", async (actor) => (await extras.unsplitMovement(actor, input.data.movementId), {}));
}

export async function movementDetailAction(raw: unknown): Promise<Outcome<{ detail: views.MovementDetailView }>> {
    const input = schema.movementIdInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.view", async (actor) => ({ detail: await extras.readMovementDetail(actor, input.data.movementId) }));
}

export async function searchNotesAction(raw: unknown): Promise<Outcome<{ notes: views.LinkedNoteView[] }>> {
    const input = schema.noteSearchInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.manage", async (actor) => ({ notes: await extras.searchNotesFor(actor, input.data.query) }));
}

export async function linkNoteAction(raw: unknown): Promise<Outcome<object>> {
    const input = schema.noteLinkInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.manage", async (actor) => (await extras.linkNote(actor, input.data.movementId, input.data.noteId), {}));
}

export async function unlinkNoteAction(raw: unknown): Promise<Outcome<object>> {
    const input = schema.noteLinkInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.manage", async (actor) => (await extras.unlinkNote(actor, input.data.movementId, input.data.noteId), {}));
}

export async function createNoteAction(raw: unknown): Promise<Outcome<{ note: views.LinkedNoteView }>> {
    const input = schema.noteCreateInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.manage", async (actor) => ({ note: await extras.createNoteFor(actor, input.data) }));
}

export async function setRecurringOptionsAction(raw: unknown): Promise<Outcome<object>> {
    const input = schema.recurringOptionsInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.manage", async (actor) => (await setRecurringOptions(actor, input.data), {}));
}
