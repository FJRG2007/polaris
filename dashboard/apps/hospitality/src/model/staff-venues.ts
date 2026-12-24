/**
 * One person at several venues: a staff profile has its own venue and may
 * also work at others (`alsoVenueIds`). One profile, one PIN; whatever they do
 * - a check, a clocking - stays with the venue they did it at.
 */

import { z } from "zod";
import { managerPin } from "./order-schemas";

/** The rows of the people who work at `venueId`: their own venue, or one of the others they work at. */
export function worksAt(venueId: string): { OR: Array<{ venueId: string } | { alsoVenueIds: { has: string } }> } {
    return { OR: [{ venueId }, { alsoVenueIds: { has: venueId } }] };
}

/** Whether a person (their own venue and the others) works at `venueId`. */
export function worksAtVenue(person: { readonly venueId: string; readonly alsoVenueIds?: readonly string[] | null }, venueId: string): boolean {
    return person.venueId === venueId || (person.alsoVenueIds ?? []).includes(venueId);
}

/** The other venues as stored: unique, never their own venue. */
export function otherVenues(home: string, ids: readonly string[]): string[] {
    return [...new Set(ids)].filter((id) => id !== home);
}

export const staffVenuesInput = z.object({
    venueId: z.string().uuid(),
    staffId: z.string().uuid(),
    /** The other venues they also work at; empty: only their own. */
    alsoVenueIds: z.array(z.string().uuid()).max(50),
    /** Their PIN, when they have one and a venue is added: checked as theirs and as no one else's there. */
    pin: managerPin.optional()
});
export type StaffVenuesInput = z.infer<typeof staffVenuesInput>;
