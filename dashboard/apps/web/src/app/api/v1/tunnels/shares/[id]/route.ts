/** DELETE /api/v1/tunnels/shares/:id - stop a share and take its address down. */

import { stopShareFor } from "@/lib/deploy/api/shares";
import { deployRoute, respond } from "@/lib/deploy/api/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const DELETE = deployRoute("stop the share", true, async ({ caller, params, url }) => {
    await stopShareFor(caller, params.id ?? "");
    return respond(url, { stopped: true });
});
