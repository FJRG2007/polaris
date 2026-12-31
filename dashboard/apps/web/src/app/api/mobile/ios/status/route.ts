/** Where this member stands with installing the iPhone app (the Downloads card). */

import { apiUser } from "@/lib/api-session";
import { rateLimit } from "@/lib/rate-limit-service";
import { installView } from "@/lib/ios-install/status";
import { installOrigin } from "@/lib/ios-install/origin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
    const user = await apiUser();
    if (user instanceof Response) return user;
    const allowed = await rateLimit(`ios-status:${user.id}`, 60, 60_000);
    if (!allowed.ok) return new Response(null, { status: 429 });
    const view = await installView(user.id, user.isAdmin, await installOrigin(request));
    return Response.json(view, { headers: { "cache-control": "no-store" } });
}
