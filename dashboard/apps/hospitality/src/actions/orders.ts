"use server";

/**
 * The floor and its orders. Taking orders needs `hospitality.use`; changing a
 * room's plan needs `hospitality.manage`. Every input is validated first.
 */

import { staffVenuesInput } from "../model/staff-venues";
import { z } from "zod";
import { ownVenue } from "../lib/audit";
import { openVenueShelf } from "../lib/shelf";
import * as orders from "../lib/orders";
import * as printing from "../lib/printing";
import * as outbox from "../lib/print-outbox";
import * as load from "../lib/service-load";
import * as staff from "../lib/staff";
import * as pickup from "../lib/pickup";
import { listVenues, resolveVenue } from "../lib/catalog";
import type { CallingBoard } from "../model/pickup";
import { voidApprover } from "../lib/approval";
import { printKitchenInput } from "../model/print-schemas";
import { invalid, outcome, type Outcome } from "../lib/outcome";
import { scoped } from "../lib/reach";
import { hospitalityT } from "../lib/i18n";
import { addLinesInput, allergiesInput, buffetRoundInput, buffetWasteInput, callInput, callingInput, collectInput, coversInput, floorInput, handoverInput, lineOnly, lineSeatInput, removeLineInput, managerInput, managerOnly, moveInput, openOrderInput, orderNoteInput, remakeInput, sendInput, splitInput, staffEditInput, staffInput, venueOnly, voidInput } from "../model/order-schemas";
import { staffGateInput, takeOverInput } from "../model/staff-mode";

export async function readServiceAction(raw: unknown): Promise<Outcome<{ service: orders.ServiceView }>> {
    const input = venueOnly.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.orders.read", async (user) => (ownVenue(user, input.data.venueId), { service: await orders.readService(input.data.venueId) }), "service");
}

const screenQuery = z.object({ venueId: z.string().uuid().nullable() });

/** The Service screen's whole first load (menu, floor, open orders) in one request. */
export async function readServiceScreenAction(raw: unknown): Promise<Outcome<load.ServiceScreenView>> {
    const input = screenQuery.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.orders.read", async (user) => {
        // A linked device only ever sees its own venue, whatever it asks for.
        const venueId = user.device ? (input.data.venueId ?? user.venueId ?? null) : input.data.venueId;
        if (user.device) ownVenue(user, venueId);
        return { ...(await load.readServiceScreen(venueId, await openVenueShelf(user))), me: user.device ? null : user.id };
    }, "service");
}

const tableOnly = z.object({ tableId: z.string().uuid() });

export async function markTableCleanAction(raw: unknown): Promise<Outcome<object>> {
    const input = tableOnly.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.orders.write", scoped(input.data, async (user) => (await orders.markTableClean(input.data.tableId, user), {})), "service");
}

export async function setCoversAction(raw: unknown): Promise<Outcome<object>> {
    const input = coversInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.orders.write", async (user) => (await orders.setCovers(input.data.orderId, input.data.covers, user), {}), "service");
}

export async function openOrderAction(raw: unknown): Promise<Outcome<{ id: string }>> {
    const input = openOrderInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.orders.write", async (user) => ({ id: await orders.openOrder(input.data, user) }), "service");
}

export async function addLinesAction(raw: unknown): Promise<Outcome<object>> {
    const input = addLinesInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.orders.write", async (user) => (await orders.addLines(input.data, user), {}), "service");
}

/**
 * Fires the pending lines and prints each station's order. `printed` is null
 * when the printing itself broke, so the waiter is told and can print again.
 */
export async function sendLinesAction(raw: unknown): Promise<Outcome<{ sent: number; fired: string[]; printed: printing.KitchenPrint | null }>> {
    const input = sendInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.orders.write", async (user) => {
        const fired = await orders.fireLines(input.data.orderId, input.data.course, user, input.data.hold);
        // The station orders print after the lines are sent; a printer problem never unsends them.
        const printed = fired.length ? await printing.quietly("kitchen order", () => outbox.printNow(input.data.orderId)) : {};
        return { sent: fired.length, fired, printed };
    }, "service");
}

/** A sent line made again at no charge, with the reason; its station order prints like a send's. */
export async function remakeLineAction(raw: unknown): Promise<Outcome<{ fired: string[]; orderId: string; printed: printing.KitchenPrint | null }>> {
    const input = remakeInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.orders.write", async (user) => {
        const { orderId, fired } = await orders.remakeLine(input.data, user);
        const printed = fired.length ? await printing.quietly("remake", () => outbox.printNow(orderId)) : {};
        return { fired, orderId, printed };
    }, "service");
}

/** A line moved to another guest's seat, also after it was sent. */
export async function setLineSeatAction(raw: unknown): Promise<Outcome<object>> {
    const input = lineSeatInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.orders.write", async (user) => {
        await orders.setLineSeat(input.data, user);
        return {};
    }, "service");
}

/** A note on the whole check, for the kitchen, the bar or every station. */
export async function setOrderNoteAction(raw: unknown): Promise<Outcome<object>> {
    const input = orderNoteInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.orders.write", async (user) => {
        await orders.setOrderNote(input.data, user);
        return {};
    }, "service");
}

/** What the guests of a check cannot eat. */
export async function setAllergiesAction(raw: unknown): Promise<Outcome<object>> {
    const input = allergiesInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.orders.write", async (user) => {
        await orders.setAllergies(input.data, user);
        return {};
    }, "service");
}

/** A station order printed again on the waiter's "Print again" (a fresh copy, never deduplicated). */
export async function printKitchenAction(raw: unknown): Promise<Outcome<{ printed: printing.KitchenPrint }>> {
    const input = printKitchenInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome(
        "hospitality.orders.write",
        scoped(input.data, async (user) => ({
            // A paper still owed is that job tried again; only one that came out is a copy, and says so.
            printed:
                (await outbox.retryOwed(input.data.orderId, input.data.lineIds)) ??
                (await printing.printKitchen(input.data.orderId, input.data.lineIds, user, true, input.data.stations, { reprint: true }))
        })),
        "service"
    );
}

/** A pending line just goes; one the kitchen has needs a reason and a manager (account or PIN). */
export async function removeLineAction(raw: unknown): Promise<Outcome<object>> {
    const input = removeLineInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome(
        "hospitality.orders.write",
        async (user) => {
            const voided = await orders.removeLine(input.data.lineId, user, input.data.version, input.data.reason, voidApprover(user, input.data.pin));
            // The stations that printed it get a VOID paper; a printer that is off never undoes the removal.
            if (voided) await printing.quietly("void ticket", () => printing.printVoid({ ...voided, by: user.name }, user));
            return {};
        },
        "service"
    );
}

/** Undo of a removed line, put back from the audit trail. */
export async function restoreLineAction(raw: unknown): Promise<Outcome<object>> {
    const input = lineOnly.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.orders.write", async (user) => {
        const back = await orders.restoreLine(input.data.lineId, user);
        // The station had a VOID paper: the order goes out again, as a fresh copy.
        if (back) await printing.quietly("restored line", () => outbox.printNow(back.orderId));
        return {};
    }, "service");
}

export async function moveOrderAction(raw: unknown): Promise<Outcome<{ id: string }>> {
    const input = moveInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.orders.write", async (user) => ({
        id: await orders.moveOrder(input.data.orderId, input.data.tableId, user, input.data.version, input.data.confirmed === true)
    }), "service");
}

export async function splitOrderAction(raw: unknown): Promise<Outcome<{ id: string }>> {
    const input = splitInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.orders.write", async (user) => ({ id: await orders.splitOrder(input.data, user) }), "service");
}

export async function saveFloorAction(raw: unknown): Promise<Outcome<{ id: string }>> {
    const input = floorInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.floor.write", scoped(input.data, async (user) => ({ id: await orders.saveFloor(input.data, user.id) })));
}

/** Hands one check, or all of someone's, to another waiter. */
export async function handOverAction(raw: unknown): Promise<Outcome<{ moved: number }>> {
    const input = handoverInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.orders.write", async (user) => ({ moved: await orders.reassignOrders(input.data, user) }), "service");
}

/** The people a table can be handed to. */
export async function readServingStaffAction(raw: unknown): Promise<Outcome<{ staff: orders.StaffView[] }>> {
    const input = venueOnly.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.orders.read", async (user) => (ownVenue(user, input.data.venueId), { staff: await orders.readServingStaff(input.data.venueId) }), "service");
}

/** Closes a check that should not be there; with sent items a manager approves (account or PIN). */
export async function voidOrderAction(raw: unknown): Promise<Outcome<object>> {
    const input = voidInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome(
        "hospitality.refunds",
        async (user) => {
            const voided = await orders.voidOrder(input.data, user, voidApprover(user, input.data.pin));
            if (voided) await printing.quietly("void ticket", () => printing.printVoid({ ...voided, by: user.name }, user));
            return {};
        },
        "service"
    );
}

/** The managers whose PIN approves a step on a shared device. */
export async function readManagersAction(raw: unknown): Promise<Outcome<{ managers: staff.ManagerView[] }>> {
    const input = venueOnly.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.staff.read", scoped(input.data, async () => ({ managers: await staff.readManagers(input.data.venueId) })));
}

export async function addManagerAction(raw: unknown): Promise<Outcome<{ id: string }>> {
    const input = managerInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.staff.write", scoped(input.data, async (user) => ({ id: await staff.addManager(input.data, user) })));
}

export async function removeManagerAction(raw: unknown): Promise<Outcome<object>> {
    const input = managerOnly.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.staff.write", scoped(input.data, async (user) => (await staff.removeManager(input.data.venueId, input.data.id, user), {}), { staffId: input.data.id }));
}

/** The people who serve, for the venue settings: with or without a PIN. */
export async function readServersAction(raw: unknown): Promise<Outcome<{ staff: staff.ServerView[]; venues: Array<{ id: string; name: string }>; gate: staff.StaffGateView }>> {
    const input = venueOnly.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.staff.read", scoped(input.data, async (user) => {
        const [people, venues, gate] = await Promise.all([staff.readServers(input.data.venueId), listVenues(user), staff.readStaffGate(input.data.venueId)]);
        // The other venues, for someone who also works at them.
        return { staff: people, venues: venues.filter((v) => v.id !== input.data.venueId), gate };
    }));
}

/** When a shared device gives its person up: idle timeout and the opt-in ask after each send. */
export async function saveStaffGateAction(raw: unknown): Promise<Outcome<{ gate: staff.StaffGateView }>> {
    const input = staffGateInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.staff.write", scoped(input.data, async (user) => ({ gate: await staff.saveStaffGate(input.data, user) })));
}

export async function addServerAction(raw: unknown): Promise<Outcome<{ id: string }>> {
    const input = staffInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.staff.write", scoped(input.data, async (user) => ({ id: await staff.addServer(input.data, user) })));
}

/** Someone on the staff renamed, given another role, or a new PIN (never one someone else has). */
export async function editStaffAction(raw: unknown): Promise<Outcome<object>> {
    const input = staffEditInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.staff.write", scoped(input.data, async (user) => (await staff.editStaff(input.data, user), {}), { staffId: input.data.id }));
}

/** The other venues someone also works at (one profile and PIN at all of them). */
export async function setStaffVenuesAction(raw: unknown): Promise<Outcome<{ alsoVenueIds: string[] }>> {
    const input = staffVenuesInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.staff.write", scoped(input.data, async (user) => ({ alsoVenueIds: await staff.setStaffVenues(input.data, user) })));
}

export async function removeServerAction(raw: unknown): Promise<Outcome<object>> {
    const input = managerOnly.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.staff.write", scoped(input.data, async (user) => (await staff.removeServer(input.data.venueId, input.data.id, user), {}), { staffId: input.data.id }));
}

/** On a shared device: whether it asks who is serving, the people to pick from, and who is on it. */
export async function readOnDutyAction(): Promise<Outcome<{ duty: staff.OnDutyView }>> {
    return outcome("hospitality.orders.read", async (user) => ({ duty: await staff.readOnDuty(user) }), "service");
}

export async function takeOverAction(raw: unknown): Promise<Outcome<{ name: string }>> {
    const input = takeOverInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.orders.write", async (user) => staff.takeOver(input.data, user), "service");
}

export async function goOffDutyAction(): Promise<Outcome<object>> {
    return outcome("hospitality.orders.write", async (user) => (await staff.goOffDuty(user), {}), "service");
}

/** The calling screen's load in one request: which venue, and its numbers. */
export async function readCallingAction(raw: unknown): Promise<Outcome<{ venueId: string | null; board: CallingBoard }>> {
    const input = callingInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.orders.read", async (user) => {
        const venue = await resolveVenue(user.device ? (user.venueId ?? null) : input.data.venueId, user);
        if (!venue) return { venueId: null, board: { preparing: [], ready: [] } };
        ownVenue(user, venue.id);
        return { venueId: venue.id, board: await pickup.readCalling(venue.id) };
    }, "board");
}

export async function callOrderAction(raw: unknown): Promise<Outcome<object>> {
    const input = callInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.orders.write", async (user) => (await pickup.callOrder(input.data.orderId, input.data.ready, user), {}), "pickup");
}

export async function collectOrderAction(raw: unknown): Promise<Outcome<object>> {
    const input = collectInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.orders.write", async (user) => (await pickup.collectOrder(input.data.orderId, input.data.collected, user), {}), "pickup");
}

/** A buffet round: checked against the buffet's limits, fired at once, its station orders printed like a send's. */
export async function buffetRoundAction(raw: unknown): Promise<Outcome<{ fired: string[]; printed: printing.KitchenPrint | null }>> {
    const input = buffetRoundInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.orders.write", async (user) => {
        const fired = await orders.addBuffetRound(input.data, user);
        const printed = fired.length ? await printing.quietly("buffet round", () => outbox.printNow(input.data.orderId)) : {};
        return { fired, printed };
    }, "service");
}

/** Leftovers on a buffet, charged per piece. */
export async function buffetWasteAction(raw: unknown): Promise<Outcome<object>> {
    const input = buffetWasteInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.orders.write", async (user) => {
        const t = await hospitalityT();
        await orders.addBuffetWaste(input.data, (name) => t("buffet.wasteLine", { name }), user);
        return {};
    }, "service");
}
