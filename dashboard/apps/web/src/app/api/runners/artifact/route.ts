// One artifact's zip, streamed through. GitHub answers with a signed address,
// which is fetched without Polaris' token.
import { z } from "zod";
import { github } from "@/lib/runners/ci-repos";
import { sameOriginRead } from "@/lib/same-origin";
import { downloadTicketHeaders } from "@/lib/download-ticket";
import { requirePermission } from "@/lib/session";
import { findServedRepo } from "@/lib/runners/served-repos";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const query = z.object({
    repo: z.string().max(140).regex(/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/),
    artifact: z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER)
});

export async function GET(request: Request): Promise<Response> {
    if (!sameOriginRead(request)) return new Response(null, { status: 403 });
    const user = await requirePermission("system.manage");
    const parsed = query.safeParse(Object.fromEntries(new URL(request.url).searchParams));
    if (!parsed.success) return new Response(null, { status: 400 });
    const repo = await findServedRepo(user.id, parsed.data.repo);
    if (!repo) return new Response(null, { status: 404 });
    try {
        const answer = await github(repo, `/actions/artifacts/${parsed.data.artifact}/zip`, { redirect: "manual" });
        const location = answer.headers.get("location");
        if (!location?.startsWith("https://")) return new Response(null, { status: 404 });
        const file = await fetch(location, { cache: "no-store", signal: request.signal });
        if (!file.ok || !file.body) return new Response(null, { status: 502 });
        const headers = new Headers({
            ...downloadTicketHeaders(request),
            "content-type": "application/zip",
            "content-disposition": `attachment; filename="artifact-${parsed.data.artifact}.zip"`,
            "x-content-type-options": "nosniff",
            "cache-control": "no-store"
        });
        const length = file.headers.get("content-length");
        if (length) headers.set("content-length", length);
        return new Response(file.body, { headers });
    } catch (caught) {
        console.error("polaris: an artifact could not be downloaded:", caught);
        return new Response(null, { status: 502 });
    }
}
