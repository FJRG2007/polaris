"use server";

/**
 * Delivery orders. Taking one and correcting its details is service work
 * (`hospitality.use`, the "service" kind of a linked device); the board, its
 * steps, the driver and the slip are the counter's dispatch work, the kind a
 * device that calls pickup numbers does ("pickup"); the venue's fee, free
 * threshold and minimum are a manager's (`hospitality.manage`). Every input is
 * validated first.
 */

import * as delivery from "../lib/delivery";
import * as orders from "../lib/orders";
import * as printing from "../lib/printing";
import * as outbox from "../lib/print-outbox";
import * as till from "../lib/till";
import { voidApprover } from "../lib/approval";
import { ownVenue } from "../lib/audit";
import { resolveVenue } from "../lib/catalog";
import { invalid, outcome, type Outcome } from "../lib/outcome";
import { scoped } from "../lib/reach";
import type { DeliveryTerms } from "../model/delivery";
import {
    deliveryBoardInput,
    deliveryCancelInput,
    deliveryCustomerInput,
    deliveryDriverInput,
    deliveryEditInput,
    deliveryOrderOnly,
    deliveryStepInput,
    deliveryTermsInput
} from "../model/delivery-schemas";
import { venueOnly } from "../model/order-schemas";

/** The board's load: the signed-in person's venue (or the device's), its deliveries and who can take them. */
export async function readDeliveryBoardAction(raw: unknown): Promise<Outcome<{ venueId: string | null; currency: string; board: delivery.DeliveryBoard }>> {
    const input = deliveryBoardInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.orders.read", async (user) => {
        const venue = await resolveVenue(user.device ? (user.venueId ?? null) : input.data.venueId, user);
        if (!venue) return { venueId: null, currency: "EUR", board: { cards: [], drivers: [] } };
        ownVenue(user, venue.id);
        return { venueId: venue.id, currency: venue.currency, board: await delivery.readDeliveryBoard(venue.id) };
    }, "pickup");
}

/** A step on the board; delivered takes the payment at the door through the till. */
export async function moveDeliveryAction(raw: unknown): Promise<Outcome<object>> {
    const input = deliveryStepInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.orders.write", async (user) => {
        await delivery.moveDelivery(input.data, user, (payment) => till.collectAtDoor(payment, user));
        return {};
    }, "pickup");
}

export async function setDeliveryDriverAction(raw: unknown): Promise<Outcome<object>> {
    const input = deliveryDriverInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.orders.write", async (user) => (await delivery.assignDriver(input.data.orderId, input.data.driverId, user), {}), "pickup");
}

export async function editDeliveryAction(raw: unknown): Promise<Outcome<object>> {
    const input = deliveryEditInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.orders.write", async (user) => (await delivery.editDelivery(input.data.orderId, input.data.details, user), {}), "service");
}

/** Cancels a delivery by voiding its check: what the kitchen has needs a reason and a manager, as any void does. */
export async function cancelDeliveryAction(raw: unknown): Promise<Outcome<object>> {
    const input = deliveryCancelInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.orders.write", async (user) => {
        await delivery.cancellable(input.data.orderId, user);
        const voided = await orders.voidOrder({ orderId: input.data.orderId, reason: input.data.reason, pin: input.data.pin }, user, voidApprover(user, input.data.pin));
        if (voided) await printing.quietly("void ticket", () => outbox.printNow(voided.orderId));
        return {};
    }, "service");
}

/** Earlier deliveries to a phone, to fill the address of a repeat customer. */
export async function findDeliveryCustomersAction(raw: unknown): Promise<Outcome<{ customers: delivery.KnownCustomer[] }>> {
    const input = deliveryCustomerInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.customers.read", async (user) => {
        ownVenue(user, input.data.venueId);
        return { customers: await delivery.findCustomers(input.data.venueId, input.data.phone) };
    }, "service");
}

/** The driver's slip on the till printer, a fresh copy each time. */
export async function printDeliverySlipAction(raw: unknown): Promise<Outcome<{ printed: printing.PrintOutcome }>> {
    const input = deliveryOrderOnly.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.orders.write", scoped(input.data, async (user) => ({ printed: await printing.printDeliverySlip(input.data.orderId, user) })), "pickup");
}

export async function readDeliveryTermsAction(raw: unknown): Promise<Outcome<{ terms: DeliveryTerms }>> {
    const input = venueOnly.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.settings.read", scoped(input.data, async () => ({ terms: await delivery.readTerms(input.data.venueId) })));
}

export async function saveDeliveryTermsAction(raw: unknown): Promise<Outcome<object>> {
    const input = deliveryTermsInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.settings.write", scoped(input.data, async (user) => (await delivery.saveTerms(input.data, user), {})));
}
