/**
 * What a phone installs from a TV's remote: the same Polaris, opening on the
 * remote and named after the TV. Read with the session, like the page itself,
 * so it names nothing to somebody who may not see the TV.
 */

import { getDevice } from "../../../../../../lib/devices";
import { requireHomeReach } from "../../../../../../lib/access";

export const dynamic = "force-dynamic";

export async function GET(
    _request: Request,
    { params }: { params: Promise<Record<string, string | string[]>> }
): Promise<Response> {
    const { id } = await params;
    if (typeof id !== "string") return new Response(null, { status: 404 });
    const { install, reach } = await requireHomeReach();
    if (!(reach.everything ? reach.within?.devices.has(id) ?? true : reach.devices.has(id))) return new Response(null, { status: 404 });
    const device = await getDevice(install.id, id).catch(() => null);
    if (!device || device.kind !== "tv") return new Response(null, { status: 404 });
    const start = `/wall/remote/${encodeURIComponent(id)}`;
    return Response.json(
        {
            id: start,
            name: device.name,
            short_name: device.name,
            start_url: start,
            scope: "/wall/remote/",
            display: "standalone",
            background_color: "#0b0c0e",
            theme_color: "#0b0c0e",
            icons: [
                {
                    src: "/polaris-mark-192.png",
                    sizes: "192x192",
                    type: "image/png",
                    purpose: "any"
                }
            ]
        },
        {
            headers: {
                "content-type": "application/manifest+json",
                "cache-control": "private, no-store"
            }
        }
    );
}
