/**
 * Which build is being served right now, as an opaque stamp.
 *
 * Polled by every open tab so an update is noticed before a click is refused by a
 * server that has never heard of this bundle's action ids (see lib/new-build).
 *
 * No session: a poll on a timer should not cost a session lookup, and the answer
 * carries nothing that has to be guarded (see lib/build-stamp).
 *
 * Named `version` rather than `build` because the repository ignores any folder
 * called `build`, so the route existed here, worked here, and 404'd on every
 * deployment - it was never in the image.
 */

import { NextResponse } from "next/server";
import { buildStamp } from "@/lib/build-stamp";
import { dataSaverActive } from "@/lib/backup-access";
import { internetOffline } from "@/lib/offline/outbound-lookup";
import { updateUnderwayNow } from "@/lib/update-timing-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** During a no-downtime rollover the old and the new container both serve for a
 *  few seconds, so this answers with whichever one took the request - which is
 *  what lets a tab learn about the update at all. */
export async function GET(): Promise<Response> {
    // `dataSaver`: the domain is on backup access, so tabs keep calls light.
    // `updating`: an update was accepted and has not landed yet, so a tab that loses
    // the server next says "updating" instead of "can't reach Polaris".
    const [dataSaver, updating] = await Promise.all([
        dataSaverActive().catch(() => false),
        updateUnderwayNow()
    ]);
    return NextResponse.json(
        { build: buildStamp(), internet: !internetOffline(), dataSaver, updating },
        { headers: { "cache-control": "no-store" } }
    );
}
