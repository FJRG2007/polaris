/**
 * Start, stop, restart or redeploy one server, for the screens that show the
 * change at once and settle it when this answers. A request rather than a server
 * action so a slow stop never holds up anything else on the page - see
 * `lib/games-power`.
 */

import { gameWords, messageText } from "../../../../../screens/game-words";
import { powerRequestSchema, runPowerAction } from "../../../../../lib/games-power";
import { refuse, sameOrigin } from "../../../../../lib/minecraft/sounds-upload";
import { host } from "@polaris/app-host";

const { requirePermissionAny } = host.session;

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
    if (!sameOrigin(request)) return refuse(403, "forbidden");
    // Signed in at all, before anything is read. Whether THIS server is theirs to
    // power is asked per server below, with the rest of the verb.
    await requirePermissionAny("games.read");
    const parsed = powerRequestSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
        return refuse(400, (await gameWords("games"))("errors.couldNotChangeTheServer"));
    }
    try {
        await runPowerAction(parsed.data.server, parsed.data.action);
        return Response.json({ ok: true }, { headers: { "cache-control": "no-store" } });
    } catch (caught) {
        return refuse(
            400,
            caught instanceof Error
                ? await messageText(caught.message)
                : (await gameWords("games"))("errors.couldNotChangeTheServer")
        );
    }
}
