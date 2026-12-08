"use server";

/**
 * What the venue picker in the app bar asks the server. Any caller with
 * `hospitality.use` may read the venues; a linked device only ever reads its
 * own. Both validate their input before any work and answer for the caller,
 * never for the address they were sent from.
 */

import { z } from "zod";
import { actorFor } from "../lib/outcome";
import type { Actor } from "../lib/audit";
import { hospitalityT } from "../lib/i18n";
import * as picker from "../lib/venue-picker";
import { openVenueShelf, venueShelfWhere } from "../lib/shelf";

const venueId = z.string().uuid();

const optionsInput = z.object({
    query: z.string().trim().max(80).default(""),
    cursor: venueId.nullable().default(null),
    ids: z.array(venueId).max(20).optional()
});

const pickInput = z.object({ venueId: venueId.nullable() });

/** The caller, or null for one who may not use Hospitality. */
async function caller(): Promise<Actor | null> {
    try {
        return await actorFor("hospitality.venues.read");
    } catch (caught) {
        if (caught instanceof Error && /NEXT_(REDIRECT|NOT_FOUND)/.test(caught.message)) throw caught;
        return null;
    }
}

const lockedTo = (actor: Actor) => (actor.device ? (actor.venueId ?? null) : null);

/** A page of the venues the caller works on, for `PagedPicker`. */
export async function venueOptionsAction(raw: unknown): Promise<{ items: picker.VenueOption[]; next: string | null } | { error: string }> {
    const t = await hospitalityT();
    const input = optionsInput.safeParse(raw);
    if (!input.success) return { error: t("errors.checkInput") };
    const actor = await caller();
    if (!actor) return { error: t("errors.generic") };
    try {
        return await picker.venueOptions(input.data, lockedTo(actor), venueShelfWhere(await openVenueShelf(actor)));
    } catch (caught) {
        console.error("polaris: the hospitality venue list failed:", caught);
        return { error: t("errors.generic") };
    }
}

/**
 * The venue the open screen is on: the one asked for when it exists, else the
 * first. A linked device answers its own venue and `locked`, whatever it asked.
 */
export async function venuePickAction(raw: unknown): Promise<{ ok: true; venue: picker.VenueOption | null; locked: boolean } | { ok: false; error: string }> {
    const t = await hospitalityT();
    const input = pickInput.safeParse(raw);
    if (!input.success) return { ok: false, error: t("errors.checkInput") };
    const actor = await caller();
    if (!actor) return { ok: false, error: t("errors.generic") };
    try {
        return { ok: true, ...(await picker.pickedVenue(input.data.venueId, lockedTo(actor), venueShelfWhere(await openVenueShelf(actor)))) };
    } catch (caught) {
        console.error("polaris: the hospitality venue pick failed:", caught);
        return { ok: false, error: t("errors.generic") };
    }
}
