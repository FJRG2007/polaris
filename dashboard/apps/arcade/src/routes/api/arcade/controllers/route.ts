/** The reader's own controller remapping for Games: read and replace. */

import { host } from "@polaris/app-host";
import {
    controllerSettingsSchema,
    loadControllerSettings,
    saveControllerSettings
} from "../../../../lib/controllers/settings";

/** Saves a reader may make in a minute: remapping every button several times over. */
const MAX_SAVES = 60;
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
    return Response.json({ settings: await loadControllerSettings(user.id) }, NO_STORE);
}

export async function PUT(request: Request): Promise<Response> {
    const user = await reader();
    if (user instanceof Response) return user;
    const limit = await host.rateLimitService.rateLimit(`arcade-controllers:${user.id}`, MAX_SAVES, 60_000);
    if (!limit.ok) return refused(429);
    const body = controllerSettingsSchema.safeParse(await request.json().catch(() => null));
    if (!body.success) return refused(400);
    await saveControllerSettings(user.id, body.data);
    return Response.json({ settings: body.data }, NO_STORE);
}
