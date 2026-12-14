/**
 * A camera's routes and which one carries it, for the viewer and the settings.
 *
 * Asked on a timer while somebody watches, which is also what keeps the routes
 * measured while it matters: each GET starts a probe round when one is due
 * (`route-manager`), and answers with what is known now rather than waiting on
 * it. The player POSTs what it sees - frames dropped, the picture's size, a
 * stall - which is the quality of the active route as the viewer experiences it.
 *
 * Server names are for whoever manages the place; a visitor lent the camera is
 * told the kind of route and nothing about the machines behind it.
 */

import { z } from "zod";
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
    const routes = manages
        ? status.routes
        : status.routes.map((route) => ({ ...route, name: null }));
    return Response.json({ ...status, routes }, { headers: NO_STORE });
}

export async function POST(
    request: Request,
    context: { params: Promise<{ id: string }> }
): Promise<Response> {
    const found = await cameraFor(context);
    if (found instanceof Response) return found;
    const parsed = playbackReportSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return new Response("Bad request", { status: 400 });
    const { camera } = found;
    const report = parsed.data;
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
