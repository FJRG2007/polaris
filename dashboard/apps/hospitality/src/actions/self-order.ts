"use server";

/**
 * Self-order from the staff side: a venue's switches and its tables' QR links
 * (a manager's, like every other venue setting), the guest rounds and calls a
 * waiter sees to on the service screen, and the counter's kiosk (a linked
 * device whose role is `kiosk`, and nothing else).
 */

import * as selfOrder from "../lib/self-order";
import { ownVenue } from "../lib/audit";
import type { KitchenPrint } from "../lib/printing";
import { invalid, outcome, type Outcome } from "../lib/outcome";
import { scoped } from "../lib/reach";
import {
    guestCallOnly,
    guestRoundInput,
    guestRoundOnly,
    kioskRoundsInput,
    rejectGuestRoundInput,
    selfOrderSwitchInput,
    selfOrderVenueInput,
    tableLinkInput
} from "../model/self-order";

export async function readSelfOrderAction(raw: unknown): Promise<Outcome<{ settings: selfOrder.SelfOrderSettings }>> {
    const input = selfOrderVenueInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.settings.read", scoped(input.data, async () => ({ settings: await selfOrder.readSelfOrder(input.data.venueId) })));
}

export async function setSelfOrderAction(raw: unknown): Promise<Outcome<{ settings: selfOrder.SelfOrderSettings }>> {
    const input = selfOrderSwitchInput.safeParse(raw);
    if (!input.success) return invalid();
    const { venueId, ...change } = input.data;
    return outcome("hospitality.settings.write", scoped(input.data, async (user) => ({ settings: await selfOrder.setSelfOrder(venueId, change, user) })));
}

/** A new link for one table: the QR printed for it stops working. */
export async function changeTableLinkAction(raw: unknown): Promise<Outcome<{ link: string }>> {
    const input = tableLinkInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.settings.write", scoped(input.data, async (user) => ({ link: await selfOrder.changeTableLink(input.data.venueId, input.data.tableId, user) })));
}

export async function readGuestQueueAction(raw: unknown): Promise<Outcome<{ queue: selfOrder.GuestQueue }>> {
    const input = selfOrderVenueInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.orders.read", async (user) => (ownVenue(user, input.data.venueId), { queue: await selfOrder.readGuestQueue(input.data.venueId) }), "service");
}

/** A guest's round on the check and to the kitchen, as a waiter's Send. */
export async function acceptGuestRoundAction(raw: unknown): Promise<Outcome<{ orderId: string; fired: number; lineIds: string[]; printed: KitchenPrint | null }>> {
    const input = guestRoundOnly.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.orders.write", scoped(input.data, async (user) => {
        const done = await selfOrder.acceptGuestRound(input.data.roundId, user);
        return { orderId: done.orderId, fired: done.fired.length, lineIds: done.fired, printed: done.printed ?? null };
    }), "service");
}

export async function rejectGuestRoundAction(raw: unknown): Promise<Outcome<object>> {
    const input = rejectGuestRoundInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.orders.write", scoped(input.data, async (user) => (await selfOrder.rejectGuestRound(input.data.roundId, input.data.reason, user), {})), "service");
}

export async function closeGuestCallAction(raw: unknown): Promise<Outcome<object>> {
    const input = guestCallOnly.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.orders.write", scoped(input.data, async (user) => (await selfOrder.closeGuestCall(input.data.callId, user), {})), "service");
}

export async function readKioskMenuAction(): Promise<Outcome<{ kiosk: selfOrder.KioskView }>> {
    return outcome("hospitality.menu.read", async (user) => ({ kiosk: await selfOrder.readKioskMenu(user) }), "kiosk");
}

export async function submitKioskRoundAction(raw: unknown): Promise<Outcome<{ answer: selfOrder.SubmitAnswer }>> {
    const input = guestRoundInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.orders.write", async (user) => ({ answer: await selfOrder.submitKioskRound(user, input.data) }), "kiosk");
}

export async function readKioskRoundsAction(raw: unknown): Promise<Outcome<{ rounds: selfOrder.GuestRoundView[] }>> {
    const input = kioskRoundsInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.orders.read", async (user) => ({ rounds: await selfOrder.readKioskRounds(user, input.data.ids) }), "kiosk");
}
