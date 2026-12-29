"use server";

/**
 * Bookings from the guest's phone, from a venue's settings: its link (made on
 * the first ask), turning it on or off with the largest party it takes, and
 * changing the link. A manager's, like every other venue setting.
 */

import * as publicBooking from "../lib/public-booking";
import { invalid, outcome, type Outcome } from "../lib/outcome";
import { scoped } from "../lib/reach";
import { menuVenueInput } from "../model/schemas";
import { bookingSettingsInput } from "../model/public-booking";

export async function readBookingLinkAction(raw: unknown): Promise<Outcome<{ booking: publicBooking.BookingLinkView }>> {
    const input = menuVenueInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.settings.read", scoped(input.data, async () => ({ booking: await publicBooking.bookingLink(input.data.venueId) })));
}

export async function setBookingAction(raw: unknown): Promise<Outcome<{ booking: publicBooking.BookingLinkView }>> {
    const input = bookingSettingsInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.settings.write", scoped(input.data, async (user) => ({ booking: await publicBooking.setBooking(input.data, user) })));
}

/** A new link: every QR or website button with the old one stops opening the booking page. */
export async function changeBookingLinkAction(raw: unknown): Promise<Outcome<{ booking: publicBooking.BookingLinkView }>> {
    const input = menuVenueInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.settings.write", scoped(input.data, async (user) => ({ booking: await publicBooking.changeBookingLink(input.data.venueId, user) })));
}
