/**
 * What the rail is allowed to show for one installed app.
 *
 * The rail no longer asks this: it is handed the same answer by the app shell on
 * the first load and by the app's own page after that (`lib/apps/installed-nav`),
 * so it arrives with the screen instead of after it. Kept for a tab still running
 * a build from before that, which asks here until it reloads.
 */

import { apiUser } from "@/lib/api-session";
import { installedNavFor } from "@/lib/apps/installed-nav";
import { readerWords } from "@/lib/i18n/reader-words";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }): Promise<Response> {
    const user = await apiUser();
    if (user instanceof Response) return user;
    const { id } = await context.params;
    const nav = await installedNavFor(user, id);
    if (!nav) return Response.json({ error: (await readerWords("api"))("errors.notFound") }, { status: 404 });
    return Response.json(nav);
}
