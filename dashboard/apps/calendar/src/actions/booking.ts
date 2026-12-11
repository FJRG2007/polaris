"use server";

/**
 * Booking pages: the owner's list and editor, and what a visitor does on a
 * public page - hold a slot, confirm it from their email, cancel or move it.
 * The visitor's actions ask for no session; the token in their link is the
 * whole of their right, and every one of them is rate limited.
 */

import { z } from "zod";
import { host } from "@polaris/app-host";
import * as booking from "../lib/booking";
import * as schemas from "../lib/schemas";
import { requireCalendarUser } from "../lib/access";
import { outcome, type Outcome } from "../lib/outcome";
import { refusedInput } from "../lib/scheduling-guard";
import * as scheduling from "../lib/scheduling-schemas";
import type {
    BookingLinkView,
    BookingPageView,
    BookingView,
    PublicBookingPage,
    SlotView
} from "../lib/scheduling-wire";

/** The address every link Polaris hands out is built on - the configured
 *  domain, never the tab's host. */
export async function linkBaseAction(): Promise<Outcome<{ base: string }>> {
    return outcome(async () => {
        await requireCalendarUser();
        return { base: await host.domainService.appBaseUrl() };
    });
}

export async function listBookingPagesAction(): Promise<Outcome<{ pages: BookingPageView[] }>> {
    return outcome(async () => ({
        pages: await booking.listBookingPages(await requireCalendarUser())
    }));
}

export async function bookingPageAction(id: unknown): Promise<Outcome<{ page: BookingPageView }>> {
    const parsed = schemas.uuidSchema.safeParse(id);
    if (!parsed.success) return refusedInput(parsed.error.issues);
    return outcome(async () => ({
        page: await booking.bookingPage(await requireCalendarUser(), parsed.data)
    }));
}

export async function createBookingPageAction(
    input: unknown
): Promise<Outcome<{ page: BookingPageView }>> {
    const parsed = scheduling.bookingPageInputSchema.safeParse(input);
    if (!parsed.success) return refusedInput(parsed.error.issues);
    return outcome(async () => ({
        page: await booking.createBookingPage(await requireCalendarUser(), parsed.data)
    }));
}

export async function updateBookingPageAction(
    id: unknown,
    input: unknown
): Promise<Outcome<{ page: BookingPageView }>> {
    const parsedId = schemas.uuidSchema.safeParse(id);
    if (!parsedId.success) return refusedInput(parsedId.error.issues);
    const parsed = scheduling.bookingPageInputSchema.safeParse(input);
    if (!parsed.success) return refusedInput(parsed.error.issues);
    return outcome(async () => ({
        page: await booking.updateBookingPage(
            await requireCalendarUser(),
            parsedId.data,
            parsed.data
        )
    }));
}

export async function duplicateBookingPageAction(
    id: unknown
): Promise<Outcome<{ page: BookingPageView }>> {
    const parsed = schemas.uuidSchema.safeParse(id);
    if (!parsed.success) return refusedInput(parsed.error.issues);
    return outcome(async () => ({
        page: await booking.duplicateBookingPage(await requireCalendarUser(), parsed.data)
    }));
}

export async function deleteBookingPageAction(id: unknown): Promise<Outcome<object>> {
    const parsed = schemas.uuidSchema.safeParse(id);
    if (!parsed.success) return refusedInput(parsed.error.issues);
    return outcome(async () => {
        await booking.deleteBookingPage(await requireCalendarUser(), parsed.data);
        return {};
    });
}

export async function listBookingsAction(
    pageId: unknown
): Promise<Outcome<{ bookings: BookingView[] }>> {
    const parsed = schemas.uuidSchema.safeParse(pageId);
    if (!parsed.success) return refusedInput(parsed.error.issues);
    return outcome(async () => ({
        bookings: await booking.listBookings(await requireCalendarUser(), parsed.data)
    }));
}

export async function cancelBookingAsOwnerAction(bookingId: unknown): Promise<Outcome<object>> {
    const parsed = schemas.uuidSchema.safeParse(bookingId);
    if (!parsed.success) return refusedInput(parsed.error.issues);
    return outcome(async () => {
        await booking.cancelBookingAsOwner(await requireCalendarUser(), parsed.data);
        return {};
    });
}

/** The host approves a booking that waited for them. */
export async function approveBookingAction(bookingId: unknown): Promise<Outcome<object>> {
    const parsed = schemas.uuidSchema.safeParse(bookingId);
    if (!parsed.success) return refusedInput(parsed.error.issues);
    return outcome(async () => {
        await booking.approveBooking(await requireCalendarUser(), parsed.data);
        return {};
    });
}

/** The host declines a booking that waited for them. */
export async function declineBookingAction(bookingId: unknown): Promise<Outcome<object>> {
    const parsed = schemas.uuidSchema.safeParse(bookingId);
    if (!parsed.success) return refusedInput(parsed.error.issues);
    return outcome(async () => {
        await booking.declineBooking(await requireCalendarUser(), parsed.data);
        return {};
    });
}

// ---------------------------------------------------------------- the visitor

const unlockInput = z.object({
    slug: scheduling.slugSchema,
    code: z.string().trim().min(1, "booking.validation.codeNeeded").max(64)
});

/** Open a page behind an access code. */
export async function unlockBookingPageAction(
    input: unknown
): Promise<Outcome<{ page: PublicBookingPage }>> {
    const parsed = unlockInput.safeParse(input);
    if (!parsed.success) return refusedInput(parsed.error.issues);
    return outcome(async () => ({
        page: await booking.unlockBookingPage(parsed.data.slug, parsed.data.code)
    }));
}

const busyWindow = z
    .object({
        from: z.string().datetime({ offset: true }),
        to: z.string().datetime({ offset: true })
    })
    .refine((value) => {
        const span = new Date(value.to).getTime() - new Date(value.from).getTime();
        return span > 0 && span <= booking.MAX_SLOT_WINDOW_DAYS * 86_400_000;
    });

/** A signed-in visitor: who they are, to fill in the form, and when they are
 *  busy in their own calendars, to warn them off a slot. Nobody signed in
 *  answers nobody and nothing. */
export async function visitorContextAction(
    input: unknown
): Promise<
    Outcome<{ person: { name: string; email: string } | null; busy: SlotView[] }>
> {
    const parsed = busyWindow.safeParse(input);
    if (!parsed.success) return refusedInput(parsed.error.issues);
    return outcome(() =>
        booking.visitorBusy({ from: new Date(parsed.data.from), to: new Date(parsed.data.to) })
    );
}

export async function requestBookingAction(input: unknown): Promise<Outcome<{ email: string }>> {
    const parsed = scheduling.bookingRequestSchema.safeParse(input);
    if (!parsed.success) return refusedInput(parsed.error.issues);
    return outcome(() => booking.requestBooking(parsed.data));
}

export async function confirmBookingAction(
    token: unknown
): Promise<
    Outcome<{
        status: "confirmed" | "requested" | "taken" | "expired" | "cancelled";
        manageToken: string | null;
    }>
> {
    const parsed = scheduling.tokenSchema.safeParse(token);
    if (!parsed.success) return refusedInput(parsed.error.issues);
    return outcome(() => booking.confirmBooking(parsed.data));
}

export async function cancelBookingAction(token: unknown): Promise<Outcome<object>> {
    const parsed = scheduling.tokenSchema.safeParse(token);
    if (!parsed.success) return refusedInput(parsed.error.issues);
    return outcome(async () => {
        await booking.cancelBooking(parsed.data);
        return {};
    });
}

const rescheduleInput = z.object({
    token: scheduling.tokenSchema,
    start: z.string().datetime({ offset: true })
});

export async function rescheduleBookingAction(
    input: unknown
): Promise<Outcome<{ start: string; end: string }>> {
    const parsed = rescheduleInput.safeParse(input);
    if (!parsed.success) return refusedInput(parsed.error.issues);
    return outcome(() => booking.rescheduleBooking(parsed.data.token, parsed.data.start));
}

// ---------------------------------------------------------------- single-use links

const linkInput = z.object({
    pageId: schemas.uuidSchema,
    label: z
        .string()
        .transform(schemas.cleanText)
        .pipe(z.string().max(120))
        .default("")
});

export async function listBookingLinksAction(
    pageId: unknown
): Promise<Outcome<{ links: BookingLinkView[] }>> {
    const parsed = schemas.uuidSchema.safeParse(pageId);
    if (!parsed.success) return refusedInput(parsed.error.issues);
    return outcome(async () => ({
        links: await booking.listBookingLinks(await requireCalendarUser(), parsed.data)
    }));
}

/** A link that books the page once, then stops working. */
export async function createBookingLinkAction(
    input: unknown
): Promise<Outcome<{ link: BookingLinkView }>> {
    const parsed = linkInput.safeParse(input);
    if (!parsed.success) return refusedInput(parsed.error.issues);
    return outcome(async () => ({
        link: await booking.createBookingLink(
            await requireCalendarUser(),
            parsed.data.pageId,
            parsed.data.label
        )
    }));
}

export async function deleteBookingLinkAction(linkId: unknown): Promise<Outcome<object>> {
    const parsed = schemas.uuidSchema.safeParse(linkId);
    if (!parsed.success) return refusedInput(parsed.error.issues);
    return outcome(async () => {
        await booking.deleteBookingLink(await requireCalendarUser(), parsed.data);
        return {};
    });
}
