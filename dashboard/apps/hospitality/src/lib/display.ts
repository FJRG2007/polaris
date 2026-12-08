/**
 * The customer-facing screen beside a till. The till's pay dialog says which
 * check it is charging and how much (`showOnDisplay`), the screen reads it back
 * (`readDisplay`) whenever the "display" topic moves. One row per numbered
 * screen of a venue; writing what is already there writes nothing.
 */

import { prisma } from "@polaris/db";
import { ownVenue, type Actor } from "./audit";
import { publishHospitalityChange } from "./live";
import { printableOrder, quietly, receiptLink } from "./printing";
import { displayView, type DisplayView } from "../model/display";
import { readCustomerScreen } from "../model/customer-screen";

const SHOWN = ["open", "billed"];

/** Puts a check and the amount being charged on a screen. A check of another venue, or one already closed, changes nothing. */
export async function showOnDisplay(input: { venueId: string; screen: number; orderId: string; amount: number }, actor: Actor): Promise<void> {
    ownVenue(actor, input.venueId);
    const order = await prisma.hospitalityOrder.findUnique({ where: { id: input.orderId }, select: { venueId: true, status: true } });
    if (!order || order.venueId !== input.venueId || !SHOWN.includes(order.status)) return;
    const key = { venueId_screen: { venueId: input.venueId, screen: input.screen } };
    const row = await prisma.hospitalityDisplay.findUnique({ where: key, select: { orderId: true, amount: true } });
    if (row && row.orderId === input.orderId && row.amount === input.amount) return;
    await prisma.hospitalityDisplay.upsert({
        where: key,
        create: { venueId: input.venueId, screen: input.screen, orderId: input.orderId, amount: input.amount },
        update: { orderId: input.orderId, amount: input.amount }
    });
    publishHospitalityChange({ venueId: input.venueId, actorId: actor.id, topic: "display" });
}

/**
 * The till closed its pay dialog. A check still owing leaves the screen; a
 * paid one stays for its thank-you, and the screen is told to read it again.
 */
export async function clearDisplay(input: { venueId: string; screen: number; orderId: string }, actor: Actor): Promise<void> {
    ownVenue(actor, input.venueId);
    const order = await prisma.hospitalityOrder.findUnique({ where: { id: input.orderId }, select: { venueId: true, status: true } });
    if (!order || order.venueId !== input.venueId) return;
    if (order.status !== "paid") {
        // Conditional: a till that moved on to another check is not undone by this one closing.
        const done = await prisma.hospitalityDisplay.updateMany({
            where: { venueId: input.venueId, screen: input.screen, orderId: input.orderId },
            data: { orderId: null, amount: null }
        });
        if (done.count === 0) return;
    }
    publishHospitalityChange({ venueId: input.venueId, actorId: actor.id, topic: "display" });
}

/** What a screen shows now: the check being paid, its thank-you, or the venue's name. */
export async function readDisplay(venueId: string, screen: number, now = Date.now()): Promise<DisplayView> {
    const [venue, row] = await Promise.all([
        prisma.hospitalityVenue.findUniqueOrThrow({ where: { id: venueId }, select: { name: true, currency: true, logo: true, footer: true, customerScreen: true } }),
        prisma.hospitalityDisplay.findUnique({ where: { venueId_screen: { venueId, screen } }, select: { orderId: true, amount: true } })
    ]);
    const found = row?.orderId ? await printableOrder(row.orderId) : null;
    const order = found && found.order.venueId === venueId ? { ...found.print, status: found.order.status, closedAt: found.order.closedAt } : null;
    const show = readCustomerScreen(venue.customerScreen);
    const view = displayView({ venueName: venue.name, currency: venue.currency, logo: venue.logo, footer: venue.footer, order, amount: row?.amount ?? null, link: null, show, now });
    if (view.state !== "paid" || !row?.orderId || !show.receiptQr) return view;
    const orderId = row.orderId;
    return { ...view, link: await quietly("receipt link", () => receiptLink(orderId)) };
}
