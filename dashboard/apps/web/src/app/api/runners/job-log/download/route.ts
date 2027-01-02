// A finished job's log as a file. Plain text, never shown by the browser itself.
import { backgroundUser } from "@/lib/session";
import { sameOriginRead } from "@/lib/same-origin";
import { downloadTicketHeaders } from "@/lib/download-ticket";
import { jobQuery, readLog } from "@/app/(app)/apps/runners/reads";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The most a download holds. */
const MAX_DOWNLOAD = 20 * 1024 * 1024;

export async function GET(request: Request): Promise<Response> {
    if (!sameOriginRead(request) || !(await backgroundUser())) return new Response(null, { status: 403 });
    const query = jobQuery.safeParse(Object.fromEntries(new URL(request.url).searchParams));
    if (!query.success) return new Response(null, { status: 400 });
    const log = await readLog(query.data, MAX_DOWNLOAD);
    if (!log.data) return new Response(null, { status: log.problem === "limited" ? 429 : 404 });
    return new Response(log.data.text, {
        headers: {
            ...downloadTicketHeaders(request),
            "content-type": "text/plain; charset=utf-8",
            "content-disposition": `attachment; filename="job-${query.data.job}.log"`,
            "x-content-type-options": "nosniff",
            "cache-control": "no-store"
        }
    });
}
