/** The reader's own controller remapping for Games: read and replace. */

import { rateLimit } from "@/lib/rate-limit-service";
import { padError, padReader } from "@/lib/arcade/pad-route";
import {
    controllerSettingsSchema,
    loadControllerSettings,
    saveControllerSettings
} from "@/lib/arcade/controller-settings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Saves a reader may make in a minute: remapping every button several times over. */
const MAX_SAVES = 60;
const NO_STORE = { headers: { "Cache-Control": "no-store" } };

export async function GET(): Promise<Response> {
    const user = await padReader();
    if (user instanceof Response) return user;
    return Response.json({ settings: await loadControllerSettings(user.id) }, NO_STORE);
}

export async function PUT(request: Request): Promise<Response> {
    const user = await padReader();
    if (user instanceof Response) return user;
    if (!(await rateLimit(`arcade-controllers:${user.id}`, MAX_SAVES, 60_000)).ok)
        return padError("tooManyRequests", 429);
    const body = controllerSettingsSchema.safeParse(await request.json().catch(() => null));
    if (!body.success) return padError("invalidRequest", 400);
    await saveControllerSettings(user.id, body.data);
    return Response.json({ settings: body.data }, NO_STORE);
}
