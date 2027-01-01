import { apiPermission } from "@/lib/api-session";
import { resolveRange } from "@/lib/metrics-shared";
import { readAppHttpRoutes } from "@/lib/deploy-service";
import { requireApplicationAccess } from "@/lib/deploy-project-access";
import { readerWords } from "@/lib/i18n/reader-words";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** What each address of a deployed app is asked for, how often it fails and how long
 *  it takes, over a preset (?range=1h|6h|1d|7d|30d) or custom window (?from=&to=
 *  in epoch ms). Read from the requests, so it takes what reading those takes. */
export async function GET(
    request: Request,
    { params }: { params: Promise<{ id: string }> }
): Promise<Response> {
    const user = await apiPermission("deploy.read");
    if (user instanceof Response) return user;
    const { id } = await params;
    // As whoever owns the project, once the reader's standing on it is checked.
    const access = await requireApplicationAccess(id, user.id, "logs.read").catch(() => null);
    if (!access) return Response.json({ error: (await readerWords("api"))("errors.serviceNotFound") }, { status: 404 });
    const url = new URL(request.url);
    const { from, to } = resolveRange(
        url.searchParams.get("range"),
        url.searchParams.get("from"),
        url.searchParams.get("to")
    );
    try {
        const routes = await readAppHttpRoutes(id, access.ownerId, from.getTime(), to.getTime());
        return Response.json({ routes });
    } catch (caught) {
        return Response.json(
            { error: caught instanceof Error ? caught.message : (await readerWords("api"))("errors.httpMetricsFailed") },
            { status: 400 }
        );
    }
}
