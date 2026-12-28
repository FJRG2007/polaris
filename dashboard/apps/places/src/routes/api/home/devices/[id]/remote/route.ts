/**
 * A TV's remote, read and pressed.
 *
 * Routes rather than server actions because the remote is left open, or put on
 * a home screen: an update renames every action under an open page, and a route
 * keeps its address. The rights are the action's own (`operateFromBrowser`).
 *
 *   GET                               ->  { device }
 *   POST { action, command?, where? } ->  { device } | { error, nearby? }
 */

import { z } from "zod";
import { host } from "@polaris/app-host";
import { getDevice } from "../../../../../../lib/devices";
import { homeInstall } from "../../../../../../lib/access";
import { placesReach } from "../../../../../../lib/sharing";
import { sameOrigin } from "../../../../../../lib/same-origin";
import { operateFromBrowser } from "../../../../../../lib/device-operation";

const { apiUser } = host.apiSession;

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "cache-control": "private, no-store" };

const bodySchema = z.object({
    action: z.string().max(40),
    command: z.unknown().optional(),
    where: z.unknown().optional()
});

export async function GET(
    _request: Request,
    { params }: { params: Promise<{ id: string }> }
): Promise<Response> {
    const user = await apiUser();
    if (user instanceof Response) return user;
    const { id } = await params;
    const [install, reach] = await Promise.all([homeInstall(), placesReach(user)]);
    if (!install || (!(reach.everything ? reach.within?.devices.has(id) ?? true : reach.devices.has(id))))
        return new Response(null, { status: 404 });
    const device = await getDevice(install.id, id).catch(() => null);
    if (!device || device.kind !== "tv") return new Response(null, { status: 404 });
    return Response.json({ device }, { headers: NO_STORE });
}

export async function POST(
    request: Request,
    { params }: { params: Promise<{ id: string }> }
): Promise<Response> {
    if (!sameOrigin(request)) return new Response(null, { status: 403 });
    const user = await apiUser();
    if (user instanceof Response) return user;
    const install = await homeInstall();
    if (!install) return new Response(null, { status: 404 });
    const body = bodySchema.safeParse(await request.json().catch(() => null));
    if (!body.success) return new Response(null, { status: 400 });
    const { id } = await params;
    const { action, command, where } = body.data;
    return Response.json(await operateFromBrowser(user, install.id, id, action, command, where), {
        headers: NO_STORE
    });
}
