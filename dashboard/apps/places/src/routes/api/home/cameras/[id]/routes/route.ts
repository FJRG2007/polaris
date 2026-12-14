/**
 * A camera's routes and which one carries it, for the viewer and the settings.
 *
 * Asked on a timer while somebody watches, which is also what keeps the routes
 * measured while it matters: each GET starts a probe round when one is due
 * (`route-manager`), and answers with what is known now rather than waiting on
 * it. The player POSTs what it sees - frames dropped, the picture's size, a
 * stall - which is the quality of the active route as the viewer experiences it.
 * Only a report from whoever manages the place is recorded against the route; a
 * visitor's stall asks for a probe instead, so a borrowed view cannot move the
 * camera for everyone.
 *
 * Server names are for whoever manages the place; a visitor lent the camera is
 * told the kind of route and nothing about the machines behind it.
 */

import { z } from "zod";
import { createHash } from "node:crypto";
import { host } from "@polaris/app-host";
import { homeInstall } from "../../../../../../lib/access";
import { mayWatchCamera } from "../../../../../../lib/sharing";
import * as routing from "../../../../../../lib/route-manager";

const { apiUser } = host.apiSession;
const { sessionCan } = host.session;

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "cache-control": "no-store" };

/** What the player reports about the picture it is showing. */
export const playbackReportSchema = z
    .object({
        droppedRatio: z.number().min(0).max(1).nullable(),
        width: z.number().int().min(0).max(16_384).nullable(),
        height: z.number().int().min(0).max(16_384).nullable(),
        stalled: z.boolean()
    })
    .strict();

async function cameraFor(context: {
    params: Promise<{ id: string }>;
}): Promise<{ camera: routing.RoutedCamera; manages: boolean } | Response> {
    const user = await apiUser();
    if (user instanceof Response) return user;
    const install = await homeInstall();
    if (!install) return new Response("Not found", { status: 404 });
    const { id } = await context.params;
    if (!(await mayWatchCamera(user, id))) return new Response("Forbidden", { status: 403 });
    const camera = await routing.routedCamera(install.id, id);
    if (!camera) return new Response("Not found", { status: 404 });
    return { camera, manages: await sessionCan(user, "home.manage") };
}

export async function GET(
    _request: Request,
    context: { params: Promise<{ id: string }> }
): Promise<Response> {
    const found = await cameraFor(context);
    if (found instanceof Response) return found;
    const { camera, manages } = found;
    // Not awaited: a probe that has to reach a server over SSH takes seconds,
    // and the answer below is what is known now. The next poll carries it.
    if (camera.enabled && !camera.privacy) void routing.probeIfDue(camera, true);
    const status = await routing.routeStatus(camera);
    if (manages) return Response.json(status, { headers: NO_STORE });
    const opaque = (id: string | null) => (id === null ? null : visitorRouteId(camera.id, id));
    return Response.json(
        {
            ...status,
            active: opaque(status.active),
            routes: status.routes.map((route) => ({ ...route, id: opaque(route.id), name: null }))
        },
        { headers: NO_STORE }
    );
}

/**
 * A route's id as a visitor sees it: a server route becomes a stable token that
 * says nothing about the machine, so the viewer can still tell routes apart and
 * notice a switch.
 */
function visitorRouteId(cameraId: string, routeId: string): string {
    if (!routeId.startsWith("server:")) return routeId;
    const token = createHash("sha256").update(`${cameraId}\n${routeId}`).digest("hex");
    return `server:${token.slice(0, 16)}`;
}

export async function POST(
    request: Request,
    context: { params: Promise<{ id: string }> }
): Promise<Response> {
    const found = await cameraFor(context);
    if (found instanceof Response) return found;
    const parsed = playbackReportSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return new Response("Bad request", { status: 400 });
    const { camera, manages } = found;
    const report = parsed.data;
    if (!manages) {
        if (report.stalled && camera.enabled && !camera.privacy)
            void routing.probeIfDue(camera, true);
        return new Response(null, { status: 204, headers: NO_STORE });
    }
    const active = routing.activeOf(camera).id;
    routing.reportOutcome(
        camera.id,
        active,
        report.stalled
            ? { ok: false, latencyMs: null }
            : {
                  ok: true,
                  latencyMs: null,
                  droppedRatio: report.droppedRatio,
                  width: report.width,
                  height: report.height
              }
    );
    return new Response(null, { status: 204, headers: NO_STORE });
}
