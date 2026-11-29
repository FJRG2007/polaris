"use server";

/**
 * Loss prevention. The report, the chain check and the settings are for
 * whoever runs the venue (`hospitality.manage`); a no-sale is a till step
 * (`hospitality.use`, a device whose role takes payments) that a manager
 * approves. Every input is validated first.
 */

import * as loss from "../lib/loss-prevention";
import { approver } from "../lib/approval";
import { ownVenue } from "../lib/audit";
import { venueOnly } from "../model/order-schemas";
import { invalid, outcome, type Outcome } from "../lib/outcome";
import { exceptionsInput, lossPreventionInput, noSaleInput, type LossPrevention } from "../model/loss-prevention";

export async function readLossPreventionAction(raw: unknown): Promise<Outcome<{ settings: LossPrevention }>> {
    const input = venueOnly.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.manage", async () => ({ settings: await loss.readSettings(input.data.venueId) }));
}

export async function saveLossPreventionAction(raw: unknown): Promise<Outcome<{ settings: LossPrevention }>> {
    const input = lossPreventionInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.manage", async (user) => ({ settings: await loss.saveSettings(input.data.venueId, input.data.settings, user) }));
}

export async function readExceptionsAction(raw: unknown): Promise<Outcome<{ view: loss.ExceptionsView }>> {
    const input = exceptionsInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.manage", async () => ({ view: await loss.readExceptions(input.data.venueId, input.data.period) }));
}

export async function verifyAuditChainAction(raw: unknown): Promise<Outcome<{ chain: loss.ChainCheck }>> {
    const input = venueOnly.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.manage", async () => ({ chain: await loss.verifyAuditChain(input.data.venueId) }));
}

export async function noSaleAction(raw: unknown): Promise<Outcome<loss.NoSaleDone>> {
    const input = noSaleInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.use", async (user) => (ownVenue(user, input.data.venueId), await loss.noSale(input.data, user, approver(user, input.data.pin))), "pay");
}
