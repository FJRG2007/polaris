/**
 * A gift card or voucher on the till's thermal printer: the venue, what it is
 * worth or gives, its limits, the dates, who it is for, the code in big type
 * and as a QR the till's scanner reads. The code is never stored, so the
 * device that has it sends it, and it is checked against the card's hash
 * before anything is printed.
 *
 * Printed as a "cash-movement" slip: a paper that is not a sale (no ticket
 * number, no VAT), which is what a gift card sold is.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { hospitalityT } from "./i18n";
import { codeHash } from "./gift-cards";
import { randomUUID } from "node:crypto";
import { HospitalityRefusal } from "./outcome";
import { printOnTill, quietly, ticketLocale, type PrintOutcome } from "./printing";
import { cardTicket } from "../model/gift-card-ticket";
import { readCode } from "../model/gift-cards";

/** Prints one card, after checking the code is its own. Every ask prints a fresh copy. */
export async function printCard(venueId: string, id: string, typed: string, key?: string): Promise<PrintOutcome> {
    const code = readCode(typed);
    const card = await prisma.hospitalityGiftCard.findUnique({ where: { id } });
    if (!code || !card || card.venueId !== venueId || card.codeHash !== codeHash(code)) throw new HospitalityRefusal("gift.refusals.unknown");
    const venue = await prisma.hospitalityVenue.findUniqueOrThrow({ where: { id: venueId }, select: { name: true, currency: true, country: true } });
    const [t, locale] = await Promise.all([hospitalityT(), ticketLocale(venue.country)]);
    const document = cardTicket({ ...card, code, venueName: venue.name, currency: venue.currency, locale }, (k, v) => t(k as never, v));
    return printOnTill(venueId, document, key ?? `gift:${id}:${randomUUID()}`);
}

/** The print that follows a sale: once per card (a retried sale prints nothing more), never failing the sale. */
export async function printCardQuietly(venueId: string, id: string, code: string): Promise<PrintOutcome | null> {
    return quietly("gift card", () => printCard(venueId, id, code, `gift:${id}`));
}
