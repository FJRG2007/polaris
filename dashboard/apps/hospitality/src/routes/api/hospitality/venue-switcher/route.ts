/**
 * `GET /api/hospitality/venue-switcher`: what the venue switcher at the top of
 * Hospitality's rail lists (BUG-0194) - every venue this account works on, the
 * localStorage key its last pick is kept under, and, for a manager, where a new
 * venue is made. A linked device answers `locked`: it works on the venue it
 * was linked to and is offered no switch.
 *
 * Only a list: the venue a screen works on is still resolved, and refused, by
 * every action on the server.
 */

import { host } from "@polaris/app-host";
import { actorFor } from "../../../../lib/outcome";
import { own } from "../../../../lib/own-permission";
import type { Actor } from "../../../../lib/audit";
import { listVenues } from "../../../../lib/catalog";
import { NEW_VENUE_PARAM, NEW_VENUE_VALUE, venueMemoryKey } from "../../../../model/venue-choice";

const NO_STORE = { "cache-control": "no-store" };

export async function GET(): Promise<Response> {
    let actor: Actor;
    try {
        actor = await actorFor("hospitality.use");
    } catch {
        return Response.json({ error: "forbidden" }, { status: 403, headers: NO_STORE });
    }
    if (actor.device) return Response.json({ locked: true, items: [], remember: null, create: null }, { headers: NO_STORE });
    const user = await host.session.requirePermission(own("hospitality.use"));
    const [venues, manager] = await Promise.all([listVenues(), host.session.sessionCan(user, own("hospitality.manage"))]);
    return Response.json(
        {
            locked: false,
            items: venues,
            remember: venueMemoryKey(user.id),
            // Added to the address of the screen the switcher is open on, so the dialog opens over it.
            create: manager ? `${NEW_VENUE_PARAM}=${NEW_VENUE_VALUE}` : null
        },
        { headers: NO_STORE }
    );
}
