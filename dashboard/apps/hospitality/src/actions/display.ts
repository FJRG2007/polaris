"use server";

/**
 * The customer-facing screen: the till puts what it charges on it, the screen
 * reads it back. Both need `hospitality.use`; a linked device stays on its venue.
 */

import * as display from "../lib/display";
import { ownVenue } from "../lib/audit";
import { resolveVenue } from "../lib/catalog";
import type { DisplayView } from "../model/display";
import { invalid, outcome, type Outcome } from "../lib/outcome";
import { displayClearInput, displayReadInput, displayShowInput } from "../model/display";

export async function readDisplayAction(raw: unknown): Promise<Outcome<{ venueId: string | null; view: DisplayView | null }>> {
    const input = displayReadInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.orders.read", async (user) => {
        const venue = await resolveVenue(user.device ? (user.venueId ?? null) : input.data.venueId, user);
        if (!venue) return { venueId: null, view: null };
        ownVenue(user, venue.id);
        return { venueId: venue.id, view: await display.readDisplay(venue.id, input.data.screen) };
    }, "display");
}

export async function showOnDisplayAction(raw: unknown): Promise<Outcome<object>> {
    const input = displayShowInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.orders.write", async (user) => (await display.showOnDisplay(input.data, user), {}), "displayPush");
}

export async function clearDisplayAction(raw: unknown): Promise<Outcome<object>> {
    const input = displayClearInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.orders.write", async (user) => (await display.clearDisplay(input.data, user), {}), "displayPush");
}
