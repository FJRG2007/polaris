/** The reader's own outfit and glider in the shooter: read and equip. */

import { host } from "@polaris/app-host";
import { lookSchema } from "../../../../lib/cosmetics/schema";
import { loadLook, saveLook } from "../../../../lib/cosmetics/settings";

/** Saves a reader may make in a minute: trying on everything several times over. */
const MAX_SAVES = 120;
const NO_STORE = { headers: { "Cache-Control": "no-store" } };

const refused = (status: number) => new Response(null, { status });

/** The reader who may play games, or the response that refuses them. */
async function reader() {
    const user = await host.apiSession.apiUser();
    if (user instanceof Response) return user;
    return (await host.session.sessionCan(user, "arcade.open")) ? user : refused(403);
}

export async function GET(): Promise<Response> {
    const user = await reader();
    if (user instanceof Response) return user;
    return Response.json({ settings: await loadLook(user.id) }, NO_STORE);
}

export async function PUT(request: Request): Promise<Response> {
    const user = await reader();
    if (user instanceof Response) return user;
    const limit = await host.rateLimitService.rateLimit(`arcade-look:${user.id}`, MAX_SAVES, 60_000);
    if (!limit.ok) return refused(429);
    const body = lookSchema.safeParse(await request.json().catch(() => null));
    if (!body.success) return refused(400);
    await saveLook(user.id, body.data);
    return Response.json({ settings: body.data }, NO_STORE);
}
